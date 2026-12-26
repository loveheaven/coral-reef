# 模型与动画分离调研

目标：避免每个角色模型都重复携带同一套动作，减小首次加载体积；按需加载动作并绑定到模型。
结论：可行。推荐「带骨骼/蒙皮的静态角色 GLB + 独立动作 GLB（可合并打包或按动作拆分）」。
目前只完成调研，未拆分或修改任何现有模型。

## 当前体积账本

| 文件 | 大小 | 内容 |
|---|---:|---|
| `model/sasha.glb` | 34.48 MB | 静态人物，无骨骼/动作；含 4 张纹理 |
| `model/sasha-rigged.glb` | 73.23 MB | 1 个 skin（107 关节）+ 18 个动作；含 4 张纹理 |

对 `sasha-rigged.glb` 的引用关系审计：

- 被网格/动画实际引用：约 43.15 MB
  - 网格/蒙皮属性与索引：25.10 MB（299,000 顶点，496,932 三角形，2 个 primitive）
  - 纹理：10.59 MB（4 张）
  - 18 个动作的关键帧数据：7.46 MB
  - 其余为节点/皮肤逆绑定矩阵/JSON
- 未被任何网格、皮肤或动画引用的缓冲区：约 29.23 MB（466 个 view，主要是旧版重复的 POSITION/NORMAL/索引/JOINTS/WEIGHTS）
- `sasha.glb` 也有 1 个未被引用的索引 view，约 5.96 MB

18 个动作体积（关键帧数据）：

| 动作 | 大小 |
|---|---:|
| Idle | 1.26 MB |
| Belly Dance | 1.78 MB |
| Sitting Rubbing Arm | 0.61 MB |
| Lie Stand Up | 0.63 MB |
| Push up to Getting Up | 0.58 MB |
| 其余 12 个（Walk、Running、Swimming、Treading Water 等） | 0.04–0.46 MB 每个 |

## 结论与收益

- 动作不是 73 MB 的主因：全部 18 个动作合计仅约 7.46 MB；其中场景实际需要的 Idle 只有 1.26 MB。
- 当前最大的直接浪费是约 29 MB 未引用的旧几何数据（rigged）和约 6 MB（static），清理引用即可减掉，不需要重导模型。
- 即使不拆文件，仅清理未引用数据：rigged 73.23 MB → 约 43.15 MB；static 34.48 MB → 约 28.51 MB。
- 分离动画：
  - 角色本体（含蒙皮）约 35.69 MB（无动作，清理引用后）
  - 动作共享包（全部 18 个）约 7.46 MB；或按动作拆分，只加载 Idle 约 1.26 MB
  - 多个角色共用动作文件时，动作只下载一次；每个新增角色只增加本体大小
- 还可以进一步压缩的项（需另行验证画质/骨骼兼容）：
  - 网格压缩（Meshopt/Draco/KTX2）：现有 emerald/teal 模型已使用 `EXT_meshopt_compression`；Sasha 的 25 MB 网格压缩空间最大
  - 纹理：当前 4 张共 10.6 MB；脸部贴图按用户要求保持不变，可评估法线/粗糙度或格式优化

## 接入方式（Three.js GLTFLoader）

1. 本体 GLB 只保留网格、材质、纹理、节点层级、skin 与 joints，删除 animations 和未引用 accessor/bufferView。
2. 动作包每个 clip 一个 GLB（或一个合并包）：
   - 只保留节点/骨骼层级（名称与本体一致）+ 动画 channels/samplers；不打包网格、纹理。
   - 也可只保留最小骨架子集；但保留完整同构骨架最简单，加载后直接取 `gltf.animations`。
3. 运行时先加载本体；需要动作时再加载对应动作 URL：
   ```js
   const animGltf = await animLoader.loadAsync('/model/runtime/sasha-idle-anim.glb');
   const mixer = new THREE.AnimationMixer(bodyScene);
   const action = mixer.clipAction(animGltf.animations[0]);
   action.play();
   ```
4. 动作轨道按节点名称绑定（Three 的 PropertyBinding 按 name 在 mixer root 子树里查找）；本体与动作包使用同一套导出节点名称即可绑定。缓存 `AnimationClip` 按 URL 复用，切换时 stop 旧 action、淡入新 action。
5. 注意：这是「同骨架共享动作」。当前动作是为 Sasha 骨架（107 关节，CC/Mixamo 命名）制作的；其他不同骨架/骨骼命名的人物不能直接共享，需要重定向（retarget）或做名称映射。

## 建议顺序

1. 先做无损清理：prune 未引用 bufferView/accessor，立即减少约 29 MB（rigged）/ 6 MB（static），模型外观与骨骼/动作不变。
2. 再做本体/动作拆分与按需加载：先只给 Sasha 接 Idle，验证绑定、阴影、动作切换；其余动作保留独立 URL 按需加载。
3. 最后再评估网格/纹理压缩；脸部贴图不做修改。
