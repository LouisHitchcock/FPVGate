"""Isolated authoritative C5MultiPilot host acceptance tests."""
import argparse,hashlib,json,pathlib,shutil,subprocess,sys
p=argparse.ArgumentParser();p.add_argument('--source-root',required=True,type=pathlib.Path);p.add_argument('--compiler',default='g++');a=p.parse_args()
here=pathlib.Path(__file__).resolve().parent;out=here/'build';out.mkdir(exist_ok=True);repo=a.source_root.resolve();manifest={}
for name in ('c5multipilot.h','c5multipilot.cpp','c5timing.h'):
 data=(repo/'lib/C5LINK'/name).read_bytes();(out/name).write_bytes(data);manifest[name]=hashlib.sha256(data).hexdigest()
for name in ('Arduino.h','config.h','c5link.h','freertos/semphr.h'):
 source=repo/'tests/native/stubs'/name;dest=out/name;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(source,dest)
(out/'source-sha256.json').write_text(json.dumps(manifest,indent=2)+'\n')
exe=out/('multipilot_timing.exe' if sys.platform=='win32' else 'multipilot_timing')
cmd=[a.compiler,'-std=c++17','-O1','-Wall','-Wextra','-Werror','-DC5_TIMING_CORE_V1=1','-I',str(out),str(out/'c5multipilot.cpp'),str(here/'test_authoritative.cpp'),'-o',str(exe)]
with (out/'compile.log').open('w') as log:r=subprocess.run(cmd,stdout=log,stderr=subprocess.STDOUT)
if r.returncode:sys.exit('Compile failed: build/compile.log')
with (out/'tests.log').open('w') as log:r=subprocess.run([str(exe)],stdout=log,stderr=subprocess.STDOUT)
if r.returncode:sys.exit('Tests failed: build/tests.log')
print('PASS: authoritative multipilot tests; logs in build/')
