# Scratch-only real-parser clock reproduction and reviewed-candidate comparison.
import argparse,difflib,hashlib,json,pathlib,shutil,subprocess,sys
p=argparse.ArgumentParser();p.add_argument('--source-root','--s3-root',dest='s3_root',required=True,type=pathlib.Path);p.add_argument('--compiler',default='g++');p.add_argument('--output-dir',type=pathlib.Path);p.add_argument('--expect-fixed',action='store_true',help='Require authoritative captures never exceed receipt; fails on the original bug');p.add_argument('--compare-candidate',action='store_true',help='Preserve current-bug reproduction then test the proposed scratch-only fix');a=p.parse_args();here=pathlib.Path(__file__).resolve().parent;source=a.s3_root.resolve();manifest={};output=a.output_dir.resolve() if a.output_dir else here;output.mkdir(parents=True,exist_ok=True)
needle='    const uint32_t candidate = micros() - t0;'
replacement='''    // Authoritative mixed-channel records can span multiple capture times.
    // Bound the latest reported slot at receipt, not the first slot. Shared
    // frequency slots may repeat an earlier dt, so use the maximum, not last.
    uint32_t reference = t0;
    if (timingActive_) {
        uint16_t latestDt = 0;
        const uint8_t* clockSample = p + 7;
        for (uint8_t i = 0; i < C5_MAX_PILOTS; ++i) {
            if (!(mask & (1u << i))) continue;
            const uint16_t dt = (uint16_t)(clockSample[2] | (clockSample[3] << 8));
            if (dt > latestDt) latestDt = dt;
            clockSample += 4;
        }
        reference += latestDt;
    }
    const uint32_t candidate = micros() - reference;'''
original=(source/'lib/C5LINK/c5link.cpp').read_text()
if a.compare_candidate: assert original.count(needle)==1
proposed=original.replace(needle,replacement)
patch='diff --git a/lib/C5LINK/c5link.cpp b/lib/C5LINK/c5link.cpp\n'+''.join(difflib.unified_diff(original.splitlines(keepends=True),proposed.splitlines(keepends=True),fromfile='a/lib/C5LINK/c5link.cpp',tofile='b/lib/C5LINK/c5link.cpp'))
if a.compare_candidate: (output/'candidate-clock-bound.patch').write_text(patch)
for mode in (('original','candidate') if a.compare_candidate else (('fixed-expectation',) if a.expect_fixed else ('original',))):
 out=output/mode;out.mkdir(exist_ok=True)
 for name in ('c5link.cpp','c5link.h','c5timing.h','c5multipilot.cpp','c5multipilot.h'):
  data=(source/'lib/C5LINK'/name).read_bytes();(out/name).write_bytes(data);manifest[name]=hashlib.sha256(data).hexdigest()
 if mode=='candidate':(out/'c5link.cpp').write_text(proposed)
 shutil.copyfile(source/'tests/native/c5link-wire/test_wire.cpp',out/'test_wire.cpp')
 for path in (here/'stubs').rglob('*'):
  if path.is_file():
   dest=out/path.relative_to(here/'stubs');dest.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(path,dest)
 legacy=out/('legacy_wire.exe' if sys.platform=='win32' else 'legacy_wire')
 legacy_cmd=[a.compiler,'-std=c++17','-O1','-Wall','-Wextra','-Werror','-I',str(out),str(out/'c5link.cpp'),str(out/'test_wire.cpp'),'-o',str(legacy)]
 with (out/'legacy-compile.log').open('w') as log:r=subprocess.run(legacy_cmd,stdout=log,stderr=subprocess.STDOUT)
 if r.returncode:sys.exit('Default build failed; '+mode+'/legacy-compile.log')
 with (out/'legacy-tests.log').open('w') as log:r=subprocess.run([str(legacy)],cwd=out,stdout=log,stderr=subprocess.STDOUT)
 if r.returncode:sys.exit('Default legacy regression failed; '+mode+'/legacy-tests.log')
 exe=out/('clock_repro.exe' if sys.platform=='win32' else 'clock_repro')
 cmd=[a.compiler,'-std=c++17','-O1','-Wall','-Wextra','-Werror','-DC5_TIMING_CORE_V1=1','-I',str(out),str(out/'c5link.cpp'),str(out/'c5multipilot.cpp'),str(here/'repro.cpp'),'-o',str(exe)]
 if mode!='original':cmd.insert(1,'-DEXPECT_CLOCK_BOUND=1')
 with (out/'compile.log').open('w') as log:r=subprocess.run(cmd,stdout=log,stderr=subprocess.STDOUT)
 if r.returncode:sys.exit('Compile failed; '+mode+'/compile.log')
 with (out/'tests.log').open('w') as log:r=subprocess.run([str(exe)],cwd=out,stdout=log,stderr=subprocess.STDOUT)
 if r.returncode:sys.exit('Repro failed; '+mode+'/tests.log')
(output/'source-sha256.json').write_text(json.dumps(manifest,indent=2)+'\n')
print('PASS original reproduction and candidate proof' if a.compare_candidate else ('PASS production clock-bound regression' if a.expect_fixed else 'PASS original behavior reproduced'))
