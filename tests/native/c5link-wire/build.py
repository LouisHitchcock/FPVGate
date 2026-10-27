"""Build the real production link in an isolated directory; no hardware or repo writes."""
import argparse, hashlib, json, pathlib, shutil, subprocess, sys
p=argparse.ArgumentParser()
p.add_argument('--source-root',required=True,type=pathlib.Path)
p.add_argument('--compiler',default='g++')
p.add_argument('--timing',action='store_true',help='Enable timing-core diagnostic parser acceptance cases')
a=p.parse_args()
here=pathlib.Path(__file__).resolve().parent
out=here/('build-timing' if a.timing else 'build');out.mkdir(exist_ok=True)
source=a.source_root.resolve()/'lib'/'C5LINK'
manifest={}
for name in ('c5link.h','c5link.cpp','c5timing.h'):
 data=(source/name).read_bytes();(out/name).write_bytes(data)
 manifest[name]=hashlib.sha256(data).hexdigest()
for f in (here/'stubs').iterdir():shutil.copyfile(f,out/f.name)
exe=out/('wire_test.exe' if sys.platform=='win32' else 'wire_test')
cmd=[a.compiler,'-std=c++17','-O1','-Wall','-Wextra','-Werror','-I',str(out),str(out/'c5link.cpp'),str(here/('test_timing_wire.cpp' if a.timing else 'test_wire.cpp')),'-o',str(exe)]
if a.timing: cmd.insert(1,'-DC5_TIMING_CORE_V1=1')
(out/'source-sha256.json').write_text(json.dumps(manifest,indent=2)+'\n')
with (out/'compile.log').open('w') as log:
 result=subprocess.run(cmd,stdout=log,stderr=subprocess.STDOUT)
if result.returncode:sys.exit('Compilation failed; see build/compile.log')
with (out/'tests.log').open('w') as log:
 result=subprocess.run([str(exe)],stdout=log,stderr=subprocess.STDOUT)
if result.returncode:sys.exit('Tests failed; see build/tests.log')
print('PASS: real c5link.cpp compiled and wire tests passed; logs in '+out.name+'/')
