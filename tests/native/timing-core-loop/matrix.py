"""Run a native old/new compatibility matrix without editing source trees."""
import argparse,csv,hashlib,json,pathlib,shutil,subprocess,sys
p=argparse.ArgumentParser()
for name in ('old-c5','old-s3','new-c5','new-s3'):p.add_argument('--'+name,required=True,type=pathlib.Path)
p.add_argument('--output-dir',required=True,type=pathlib.Path)
p.add_argument('--compiler',default='g++')
p.add_argument('--allow-diagnostic-usb-history',action='store_true',help='Allow measured new-C5 diagnostic USB history changes only; S3 history and all passes must still match')
a=p.parse_args();here=pathlib.Path(__file__).resolve().parent;out=a.output_dir.resolve();out.mkdir(parents=True,exist_ok=True)
results={}
for name,c5,s3,diag,active in [('old-old',a.old_c5,a.old_s3,False,False),('new-old',a.new_c5,a.old_s3,True,False),('old-new',a.old_c5,a.new_s3,True,False),('new-new',a.new_c5,a.new_s3,True,True)]:
 case=out/name;case.mkdir(exist_ok=True)
 for filename in ('build.py','test_loop.cpp'):shutil.copyfile(here/filename,case/filename)
 shutil.copytree(here/'stubs',case/'stubs',dirs_exist_ok=True)
 cmd=[sys.executable,str(case/'build.py'),'--c5-root',str(c5.resolve()),'--s3-root',str(s3.resolve()),'--compiler',a.compiler]
 if diag:cmd+=['--timing-core']
 if active:cmd+=['--expect-authoritative']
 with (case/'run.log').open('w') as log:r=subprocess.run(cmd,stdout=log,stderr=subprocess.STDOUT)
 result={'passed':r.returncode==0,'returncode':r.returncode,'diagnostic_flag':diag,'expect_authoritative':active,'hashes':{}}
 for filename in ('passes.csv','peaks.csv','summary.csv','source-sha256.json'):
  f=case/'build'/filename
  if f.exists():result['hashes'][filename]=hashlib.sha256(f.read_bytes()).hexdigest()
 results[name]=result
comparisons=[]
for name in ('new-old','old-new'):
 for filename in ('passes.csv','peaks.csv','summary.csv'):
  expected=out/'old-old/build'/filename;actual=out/name/'build'/filename
  same=expected.exists() and actual.exists() and expected.read_bytes()==actual.read_bytes()
  item={'case':name,'artifact':filename,'byte_identical_to_old_old':same}
  if not same and expected.exists() and actual.exists():
   left=expected.read_text().splitlines();right=actual.read_text().splitlines()
   item['expected_lines']=len(left);item['actual_lines']=len(right)
   item['first_differences']=[{'line':i+1,'baseline':x,'actual':y} for i,(x,y) in enumerate(zip(left,right)) if x!=y][:5]
  comparisons.append(item)
# Preserve all exact byte comparisons. A diagnostic USB history exception is
# explicit and never applies to S3 rows or either route's pass records.
route_comparisons=[]
for name in ('new-old','old-new'):
 baseline=out/'old-old/build/peaks.csv';candidate=out/name/'build/peaks.csv'
 equal=False;changed_usb=0;time_changed_usb=0;details=[]
 if baseline.exists() and candidate.exists():
  with baseline.open() as f:left=list(csv.DictReader(f))
  with candidate.open() as f:right=list(csv.DictReader(f))
  equal=[r for r in left if r['route']=='s3']==[r for r in right if r['route']=='s3']
  usb_left=[r for r in left if r['route']=='usb'];usb_right=[r for r in right if r['route']=='usb']
  identity=('profile','route','seat','poll_us')
  same_usb_schedule=[tuple(r[k] for k in identity) for r in usb_left]==[tuple(r[k] for k in identity) for r in usb_right]
  times=('first_us','last_us','level_first_us','level_last_us')
  for l,r in zip(usb_left,usb_right):
   if l!=r:
    changed_usb+=1
    if any(l[k]!=r[k] for k in times):time_changed_usb+=1
    if len(details)<5:details.append({'baseline':l,'actual':r})
 else:same_usb_schedule=False
 route_comparisons.append({'case':name,'s3_history_rows_identical':equal,'usb_poll_schedule_identical':same_usb_schedule,'usb_history_changed_rows':changed_usb,'usb_history_rows_with_time_changes':time_changed_usb,'first_usb_differences':details})
for c in comparisons:
 c['accepted']=c['byte_identical_to_old_old']
 if a.allow_diagnostic_usb_history and c['case']=='new-old' and c['artifact']=='peaks.csv':
  route=next(r for r in route_comparisons if r['case']=='new-old')
  c['accepted']=route['s3_history_rows_identical'] and route['usb_poll_schedule_identical']
  c['explicit_diagnostic_usb_history_exception']=True
passed=all(x['passed'] for x in results.values()) and all(x['accepted'] for x in comparisons)
manifest={'passed':passed,'allow_diagnostic_usb_history':a.allow_diagnostic_usb_history,'cases':results,'fallback_comparisons':comparisons,'route_comparisons':route_comparisons}
(out/'matrix-result.json').write_text(json.dumps(manifest,indent=2)+'\n')
report='# Native compatibility matrix\n\n'+('PASS' if passed else 'FAIL / differences preserved')+'\n\n| C5 / S3 | Diagnostic flag | Native run | Expected ownership |\n| --- | --- | --- | --- |\n'
for name,r in results.items():report+='| '+name+' | '+str(r['diagnostic_flag'])+' | '+('PASS' if r['passed'] else 'FAIL')+' | '+('authoritative, zero USB/S3 pass delta' if r['expect_authoritative'] else 'legacy fallback')+' |\n'
report+='\nFallback byte comparisons against old/old:\n\n'
for c in comparisons:report+='- '+c['case']+' '+c['artifact']+': '+('IDENTICAL' if c['byte_identical_to_old_old'] else 'DIFFERENT / missing')+'\n'
report+='\nS3 history rows and diagnostic USB changes:\n\n'
for route in route_comparisons:
 report+='- '+route['case']+': S3 history '+('IDENTICAL' if route['s3_history_rows_identical'] else 'DIFFERENT')+'; USB history changed rows '+str(route['usb_history_changed_rows'])+', including '+str(route['usb_history_rows_with_time_changes'])+' rows with timestamp fields changed.\n'
if a.allow_diagnostic_usb_history:
 report+='\nExplicit diagnostic acceptance: new-C5/old-S3 may change USB history only. S3 history rows and the complete pass/summary CSVs must remain identical. The new diagnostic core caps provisional history below the final anchor, holds merge history above Exit and publishes the final anchor with the live pass. Raw byte differences remain listed above and in JSON. This exception does not establish default flag-off USB history equivalence; that mode is not one of these four cases.\n'
report+='\nEvery case retains build/compile.log, build/tests.log, run.log, CSV outputs and copied-source hashes. matrix-result.json records output hashes and any first mismatches; no failures are suppressed. Diagnostic flag is global to the native compilation; legacy sources ignore it. Harness source copies only are adapted for conditional API assertions; production CPP files are copied without rewriting. This is deterministic native coverage, not hardware/RF validation.\n'
(out/'matrix-report.md').write_text(report)
print('PASS matrix' if passed else 'FAIL matrix; see matrix-report.md and matrix-result.json')
sys.exit(0 if passed else 1)
