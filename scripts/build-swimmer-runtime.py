"""Build a Swim-only deployment GLB; never modify the full source asset."""
import argparse
import copy
import hashlib
import json
import pathlib
import struct

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--source', default='model/realistic_old_russian_guy_swim.glb')
parser.add_argument('--output-dir', default='model/runtime')
args = parser.parse_args()
raw = pathlib.Path(args.source).read_bytes()
json_size = struct.unpack_from('<I', raw, 12)[0]
doc = json.loads(raw[20:20 + json_size])
bin_offset = 28 + json_size
assert not doc.get('extensionsUsed'), 'Review extension buffer references before pruning'
clips = [a for a in doc['animations'] if a['name'] == 'Swim']
assert len(clips) == 1 and all(c['target']['path'] != 'weights' for c in clips[0]['channels'])
assert all(not any(m.get('weights', [])) for m in doc['meshes'])
assert all(not any(n.get('weights', [])) for n in doc['nodes'])
doc['animations'] = clips
for mesh in doc['meshes']:
    mesh.pop('weights', None)
    if 'extras' in mesh:
        mesh['extras'].pop('targetNames', None)
    for primitive in mesh['primitives']:
        primitive.pop('targets', None)
for node in doc['nodes']:
    node.pop('weights', None)

accessors, views, binary = [], [], bytearray()
accessor_map, view_map = {}, {}
old_accessors, old_views = doc['accessors'], doc['bufferViews']

def use_view(index):
    if index not in view_map:
        view = copy.deepcopy(old_views[index])
        assert view.get('buffer', 0) == 0
        binary.extend(b'\x00' * (-len(binary) % 4))
        start = bin_offset + view.get('byteOffset', 0)
        view['byteOffset'] = len(binary)
        binary.extend(raw[start:start + view['byteLength']])
        view_map[index] = len(views)
        views.append(view)
    return view_map[index]

def use_accessor(index):
    if index not in accessor_map:
        acc = copy.deepcopy(old_accessors[index])
        if 'bufferView' in acc:
            # Exporters can put base geometry and all morphs in the same view.
            # Copy this accessor's elements, not the entire backing view.
            view = old_views[acc['bufferView']]
            widths = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
            sizes = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
            width = widths[acc['type']] * sizes[acc['componentType']]
            stride = view.get('byteStride', width)
            start = bin_offset + view.get('byteOffset', 0) + acc.get('byteOffset', 0)
            binary.extend(bytes(-len(binary) % 4))
            offset = len(binary)
            if stride == width:
                binary.extend(raw[start:start + width * acc['count']])
            else:
                for i in range(acc['count']):
                    binary.extend(raw[start + i * stride:start + i * stride + width])
            acc['bufferView'] = len(views)
            acc.pop('byteOffset', None)
            views.append({'buffer': 0, 'byteOffset': offset, 'byteLength': len(binary) - offset})
        if 'sparse' in acc:
            for key in ['indices', 'values']:
                acc['sparse'][key]['bufferView'] = use_view(acc['sparse'][key]['bufferView'])
        accessor_map[index] = len(accessors)
        accessors.append(acc)
    return accessor_map[index]

for mesh in doc['meshes']:
    for p in mesh['primitives']:
        p['attributes'] = {k: use_accessor(v) for k, v in p['attributes'].items()}
        if 'indices' in p:
            p['indices'] = use_accessor(p['indices'])
for skin in doc.get('skins', []):
    if 'inverseBindMatrices' in skin:
        skin['inverseBindMatrices'] = use_accessor(skin['inverseBindMatrices'])
for animation in clips:
    for sampler in animation['samplers']:
        for key in ['input', 'output']:
            sampler[key] = use_accessor(sampler[key])
for image in doc.get('images', []):
    if 'bufferView' in image:
        image['bufferView'] = use_view(image['bufferView'])
doc['accessors'], doc['bufferViews'] = accessors, views
doc['buffers'] = [{'byteLength': len(binary)}]
text = json.dumps(doc, separators=(',', ':'), ensure_ascii=False).encode()
text += b' ' * (-len(text) % 4)
binary.extend(b'\x00' * (-len(binary) % 4))
result = struct.pack('<III', 0x46546c67, 2, 28 + len(text) + len(binary))
result += struct.pack('<II', len(text), 0x4e4f534a) + text
result += struct.pack('<II', len(binary), 0x004e4942) + binary
digest = hashlib.sha256(result).hexdigest()[:12]
out = pathlib.Path(args.output_dir)
out.mkdir(parents=True, exist_ok=True)
filename = 'russian-swim-' + digest + '.glb'
(out / filename).write_bytes(result)
report = {'source': args.source, 'sourceBytes': len(raw), 'runtimeBytes': len(result),
          'url': '/model/runtime/' + filename, 'animation': 'Swim',
          'morphTargets': 0, 'images': len(doc.get('images', [])),
          'note': 'Swim-only: original clip retained in full source, not runtime.'}
(out / 'report.json').write_text(json.dumps(report, indent=2))
print(json.dumps(report, indent=2))
