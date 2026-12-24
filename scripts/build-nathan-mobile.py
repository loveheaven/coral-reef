"""Make a mobile Nathan GLB with a 2K color atlas; preserve all other data."""
import hashlib
import io
import json
from pathlib import Path
import struct
from PIL import Image

root = Path(__file__).resolve().parent.parent
raw = (root / 'model/nathan_animated_003_-_walking_3d_man.glb').read_bytes()
json_size = struct.unpack_from('<I', raw, 12)[0]
doc = json.loads(raw[20:20 + json_size])
binary = raw[28 + json_size:28 + json_size + doc['buffers'][0]['byteLength']]
assert len(doc['images']) == 1
image_view = doc['images'][0]['bufferView']
packed = bytearray()
for index, view in enumerate(doc['bufferViews']):
    assert view.get('buffer', 0) == 0 and not view.get('extensions')
    start = view.get('byteOffset', 0)
    data = binary[start:start + view['byteLength']]
    if index == image_view:
        image = Image.open(io.BytesIO(data)).convert('RGB')
        image.thumbnail((2048, 2048), Image.Resampling.LANCZOS)
        output = io.BytesIO()
        image.save(output, format='JPEG', quality=92, subsampling=0, optimize=True)
        data = output.getvalue()
    packed.extend(bytes(-len(packed) % 4))
    view['byteOffset'], view['byteLength'] = len(packed), len(data)
    packed.extend(data)
doc['buffers'][0]['byteLength'] = len(packed)
text = json.dumps(doc, separators=(',', ':')).encode()
text += b' ' * (-len(text) % 4)
packed.extend(bytes(-len(packed) % 4))
result = struct.pack('<III', 0x46546c67, 2, 28 + len(text) + len(packed))
result += struct.pack('<II', len(text), 0x4e4f534a) + text
result += struct.pack('<II', len(packed), 0x004e4942) + packed
filename = 'nathan-mobile-' + hashlib.sha256(result).hexdigest()[:12] + '.glb'
out = root / 'model/runtime'
out.mkdir(parents=True, exist_ok=True)
(out / filename).write_bytes(result)
(out / 'nathan-report.json').write_text(json.dumps({'url': '/model/runtime/' + filename}))
print(json.dumps({'file': filename, 'bytes': len(result), 'textureSize': image.size}))
