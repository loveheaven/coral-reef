"""Replace only Sasha's independent face color. Usage: python3 replace-face.py edit.png new.glb"""
import hashlib,io,json,struct,sys
from pathlib import Path
from PIL import Image

def unpack(path):
 raw=path.read_bytes();n=struct.unpack_from('<I',raw,12)[0]
 return json.loads(raw[20:20+n]),raw[28+n:]

def main():
 if len(sys.argv)!=3:raise SystemExit('Usage: python3 replace-face.py edit.png new.glb')
 source=Path(__file__).resolve().parent.parent/'sasha.glb';output=Path(sys.argv[2]);assert not output.exists(),'Output must be new'
 image=Image.open(sys.argv[1]);assert image.format=='PNG' and image.size==(2048,2048),'Use original-size 2048x2048 PNG'
 image=image.convert('RGB');encoded=io.BytesIO();image.save(encoded,format='PNG')
 j,buf=unpack(source);material=next(m for m in j['materials'] if m.get('name')=='Sasha_FACE_edit_this_color');info=material['pbrMetallicRoughness']['baseColorTexture'];assert info['texCoord']==1
 target=j['images'][j['textures'][info['index']]['source']]['bufferView'];chunks=[buf[v.get('byteOffset',0):v.get('byteOffset',0)+v['byteLength']] for v in j['bufferViews']];new=bytearray()
 for i,v in enumerate(j['bufferViews']):
  chunk=encoded.getvalue() if i==target else chunks[i];new+=b'\0'*((-len(new))%4);v['byteOffset']=len(new);v['byteLength']=len(chunk);new+=chunk
 new+=b'\0'*((-len(new))%4);j['buffers'][0]['byteLength']=len(new);jb=json.dumps(j,separators=(',',':')).encode();jb+=b' '*((-len(jb))%4);body=struct.pack('<II',len(jb),0x4e4f534a)+jb+struct.pack('<II',len(new),0x004e4942)+new;output.write_bytes(struct.pack('<III',0x46546c67,2,12+len(body))+body)
 k,data=unpack(output)
 for i,v in enumerate(k['bufferViews']):
  actual=data[v.get('byteOffset',0):v.get('byteOffset',0)+v['byteLength']]
  assert actual==(encoded.getvalue() if i==target else chunks[i])
 print(str(output),hashlib.sha256(output.read_bytes()).hexdigest())
if __name__=='__main__':main()
