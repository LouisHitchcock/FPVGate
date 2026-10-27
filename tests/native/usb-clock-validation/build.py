"""Build two isolated real C5 USB endpoints and run real RH client replay."""
import argparse,hashlib,json,pathlib,shutil,subprocess,sys
p=argparse.ArgumentParser();p.add_argument('--c5-root',required=True,type=pathlib.Path);p.add_argument('--s3-root',required=True,type=pathlib.Path);p.add_argument('--rh-root',required=True,type=pathlib.Path);p.add_argument('--compiler',default='g++');p.add_argument('--output-dir',type=pathlib.Path);p.add_argument('--anchor-max',type=int,choices=(254,255),default=254);a=p.parse_args()
here=pathlib.Path(__file__).resolve().parent;out=(a.output_dir.resolve() if a.output_dir else here/'build');out.mkdir(parents=True,exist_ok=True);manifest={}
for mode in ('default','diagnostic'):
 target=out/mode;target.mkdir(exist_ok=True)
 for name in ('rh_usb.cpp','rh_usb.h','passcore.h','level_filter.h'):
  data=(a.c5_root/'multipilot/src'/name).read_bytes();(target/name).write_bytes(data);manifest['c5/'+name]=hashlib.sha256(data).hexdigest()
 data=(a.c5_root/'multipilot/test/test_rh_usb.cpp').read_bytes();(target/'test_rh_usb.cpp').write_bytes(data);manifest['c5/test_rh_usb.cpp']=hashlib.sha256(data).hexdigest()
 exe=target/('usb_sim.exe' if sys.platform=='win32' else 'usb_sim')
 cmd=[a.compiler,'-std=c++17','-O1','-Wall','-Wextra','-Werror','-I',str(target),str(target/'rh_usb.cpp'),str(target/'test_rh_usb.cpp'),'-o',str(exe)]
 if mode=='diagnostic':cmd.insert(1,'-DC5_TIMING_CORE_V1=1')
 with (target/'compile.log').open('w') as log:r=subprocess.run(cmd,stdout=log,stderr=subprocess.STDOUT)
 if r.returncode:sys.exit('Compile failed: build/'+mode+'/compile.log')
for relative in ('src/interface/serial_node.py','src/interface/RHInterface.py','src/interface/BaseHardwareInterface.py','src/interface/Node.py','src/server/static/marshal.js'):
 manifest['rh/'+relative]=hashlib.sha256((a.rh_root/relative).read_bytes()).hexdigest()
(out/'source-sha256.json').write_text(json.dumps(manifest,indent=2)+'\n')
cmd=[sys.executable,str(here/'test_alignment.py'),'--c5-root',str(a.c5_root.resolve()),'--s3-root',str(a.s3_root.resolve()),'--rh-root',str(a.rh_root.resolve()),'--build-dir',str(out),'--anchor-max',str(a.anchor_max)]
with (out/'tests.log').open('w') as log:r=subprocess.run(cmd,stdout=log,stderr=subprocess.STDOUT)
print('PASS alignment' if r.returncode==0 else 'FAIL alignment; failures retained in build/tests.log and evidence.json')
sys.exit(r.returncode)
