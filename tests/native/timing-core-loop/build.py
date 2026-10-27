"""Compile unmodified C5 and S3 portable production code in a native closed loop."""
import argparse,hashlib,json,pathlib,shutil,subprocess,sys
p=argparse.ArgumentParser()
p.add_argument('--c5-root',required=True,type=pathlib.Path)
p.add_argument('--s3-root',required=True,type=pathlib.Path)
p.add_argument('--compiler',default='g++')
p.add_argument('--timing-core',action='store_true')
p.add_argument('--expect-authoritative',action='store_true',help='Require negotiated timing and zero cross-route pass difference')
a=p.parse_args();here=pathlib.Path(__file__).resolve().parent
out=here/'build';out.mkdir(exist_ok=True)
manifest={}
groups=[('c5',a.c5_root.resolve()/'multipilot/src',('node_core.h','node_core.cpp','meter.h','meter.cpp','rh_usb.h','rh_usb.cpp')),('s3',a.s3_root.resolve()/'lib/C5LINK',('c5link.h','c5link.cpp','c5multipilot.h','c5multipilot.cpp'))]
for label,source,names in groups:
 names=tuple(sorted(set(names) | {header.name for header in source.glob('*.h')}))
 for name in names:
  data=(source/name).read_bytes();(out/name).write_bytes(data)
  manifest[label+'/'+name]=hashlib.sha256(data).hexdigest()
for path in (here/'stubs').rglob('*'):
 if path.is_file():
  dest=out/path.relative_to(here/'stubs');dest.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(path,dest)
(out/'source-sha256.json').write_text(json.dumps(manifest,indent=2)+'\n')
exe=out/('closed_loop.exe' if sys.platform=='win32' else 'closed_loop')
sources=['node_core.cpp','meter.cpp','rh_usb.cpp','c5link.cpp','c5multipilot.cpp']
cmd=[a.compiler]+(['-DC5_TIMING_CORE_V1=1'] if a.timing_core else [])+['-std=c++17','-O1','-Wall','-Wextra','-Werror','-I',str(out)]+[str(out/name) for name in sources]+[str(here/'test_loop.cpp'),'-o',str(exe)]
header=(out/'c5link.h').read_text()
if 'timingCoreV1()' in header: cmd.insert(1,'-DLOOP_HAVE_S3_TIMING=1')
if a.expect_authoritative: cmd.insert(1,'-DLOOP_EXPECT_AUTHORITATIVE=1')
with (out/'compile.log').open('w') as log:r=subprocess.run(cmd,stdout=log,stderr=subprocess.STDOUT)
if r.returncode:sys.exit('Compile failed: build/compile.log')
with (out/'tests.log').open('w') as log:r=subprocess.run([str(exe)],cwd=out,stdout=log,stderr=subprocess.STDOUT)
if r.returncode:sys.exit('Closed-loop test failed: build/tests.log')
print('PASS: production C5 + S3 + RH USB closed loop; results and logs in build/')
