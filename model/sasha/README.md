# Sasha — final model and face editing

Runtime source: **../sasha.glb**, user-approved v13, SHA256 `00f1f9b5b926078a3d963871341d554767b9fb253324465719d5be89f0e176e0`.

The approved v10 shape/ears/folds remain intact. The face has its own material `Sasha_FACE_edit_this_color`: base color uses UV1, original normal/roughness maps use UV0. The body retains its original atlas. Sasha stands beside the beach loungers, facing the sea.

Retained editing essentials:
- `face-basecolor.png`: approved 2048×2048 face color, exactly the image embedded in the final model.
- `face-original.png`: continuous face texture before AI color correction, for future edits.
- `face-mask.png`: reference face coverage mask; do not paint it into the texture.
- `skin-reference.png`: user-selected complexion reference.
- `repair-prompt.txt`: prompt used with Venus gemini-nano-banana-3 (original face + complexion reference).
- `validation.json`: final import verification; old paths are historical provenance.
- `replace-face.py`: dependency-light replacement utility (Python + Pillow). Run `python3 model/sasha/replace-face.py edited.png new-model.glb`; output must not already exist. Keeps all resources except the independent face base color byte-identical.

Keep edits at 2048×2048 without moving features or UV boundaries. The discarded trials, intermediate renders and redundant original GLB were removed at the user's request. The authoritative model is ../sasha.glb, not an older separate-face or v10 path.

Dev/build stages the exact source bytes under a content-hashed model/runtime/sasha-*.glb. Upload that object to Cloudflare R2 before deploying.

Placement in src/world/glb-people.js: height 1.64m, tangent offset +2.5m and seaward offset +0.2m from beachLoungerSpot. Local +Z faces the sea using atan2(outX, outZ); feet are grounded with islandGroundAt.
