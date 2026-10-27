"""Variable-phase replay through real C5 core, RH SerialNode/history and actual Marshal JS."""
import argparse,importlib.util,json,pathlib,subprocess,sys,types
p=argparse.ArgumentParser();p.add_argument('--c5-root',required=True,type=pathlib.Path);p.add_argument('--s3-root',required=True,type=pathlib.Path);p.add_argument('--rh-root',required=True,type=pathlib.Path);p.add_argument('--build-dir',required=True,type=pathlib.Path);p.add_argument('--anchor-max',type=int,choices=(254,255),default=254);a=p.parse_args();here=pathlib.Path(__file__).resolve().parent
diagnostics_path=here/'tools/rh_usb_poll_diagnostics.py'
if not diagnostics_path.exists():diagnostics_path=a.s3_root/'tools/rh_usb_poll_diagnostics.py'
spec=importlib.util.spec_from_file_location('extended_diagnostics',diagnostics_path);diagnostics=importlib.util.module_from_spec(spec);spec.loader.exec_module(diagnostics)
phases=[(0,0,900,100),(111,222,100,900),(999,501,999,0),(700,300,0,999)]
runs=[];failures=[]
def execute(name,mode,phase,delayed=False,enter=140,exit_at=110,peak=200,stock=False):
 args=types.SimpleNamespace(c5_root=a.c5_root,rh_root=a.rh_root,usb_sim=(a.build_dir/mode/('usb_sim.exe' if sys.platform=='win32' else 'usb_sim')).resolve())
 try:
  result=diagnostics.run(args,not stock,delayed,True,quant_phases=phase,enter_at=enter,exit_at=exit_at,peak_level=peak,capture=True,strict_counts=False)
  payload={'values':result['history_values'],'times':result['history_times'],'enter':enter,'exit':exit_at}
  js=subprocess.run(['node',str(here/'marshal_actual.js'),str(a.rh_root/'src/server/static/marshal.js')],input=json.dumps(payload),text=True,capture_output=True,check=True)
  laps=json.loads(js.stdout);actual=[r['lap_time_stamp']/1000 for r in laps if not r['deleted']]
  result['actual_marshal_laps']=laps;result['actual_marshal_times']=actual
  result['actual_marshal_errors_ms']=[(r-l)*1000 for r,l in zip(actual,result['live'])]
  result['actual_marshal_worst_ms']=max(map(abs,result['actual_marshal_errors_ms']),default=None)
  result['fixture_matches_actual_marshal']=len(actual)==len(result['recalculated']) and all(abs(x-y)<1e-10 for x,y in zip(actual,result['recalculated']))
  expected_anchor=min(peak if peak>enter else enter+1,a.anchor_max)
  final_pairs=[pair for pair in result['pairs'] if pair['pass_stats'][0]==1 and len(pair['extremums'])>=8 and pair['extremums'][3]==expected_anchor]
  result['expected_anchor']=expected_anchor
  result['final_anchor_pairs']=final_pairs
  result['same_snapshot_anchor']=any(pair['pass_stats'][1:3]==pair['extremums'][4:6] and pair['extremums'][6:8]==[0,0] for pair in final_pairs)
  result['wire_255_history_points']=sum(pair['extremums'][3]==255 for pair in result['pairs'])
  result['client_255_history_points']=result['history_values'].count(255)
  result['client_254_history_points']=result['history_values'].count(254)
  result['wire_invalid_history_points']=sum(not(0<pair['extremums'][3]<result['max_rssi_value']) for pair in result['pairs'])
  checks={'actual_marshal_fixture_agreement':result['fixture_matches_actual_marshal'],'one_live_pass':len(result['live'])==1}
  if mode=='default':checks['known_1_3ms_counterexample_preserved']=len(actual)==1 and abs(result['actual_marshal_worst_ms']-1.3)<1e-6
  else:
   checks['one_marshal_pass']=len(actual)==1
   checks['strict_live_marshal_within_1ms']=len(actual)==1 and result['actual_marshal_worst_ms']<=1.0
   checks['point_anchor_and_counter_same_snapshot']=result['same_snapshot_anchor']
  result.update({'name':name,'mode':mode,'stock_second_read':stock,'checks':checks,'passed':all(checks.values())})
  runs.append(result)
  if not result['passed']:failures.append({'name':name,'failed_checks':[k for k,v in checks.items() if not v]})
  print(('PASS ' if result['passed'] else 'FAIL ')+name+': live='+str(len(result['live']))+' marshal='+str(len(actual))+' error_ms='+str(result['actual_marshal_worst_ms'])+' wire255='+str(result['wire_255_history_points'])+' client255='+str(result['client_255_history_points']),flush=True)
 except Exception as error:
  failures.append({'name':name,'exception':repr(error)});runs.append({'name':name,'passed':False,'exception':repr(error)});print('FAIL '+name+': '+repr(error),flush=True)
 # Preserve evidence even if later cases fail.
 (a.build_dir/'evidence.json').write_text(json.dumps({'runs':runs,'failures':failures},indent=2)+'\n')
execute('default_original_quantization','default',phases[0])
# Invoke the unchanged original regression assertions, without its fixed build
# path/setup. Its quantized input is the real default run captured above.
old_spec=importlib.util.spec_from_file_location('original_post_soak',a.s3_root/'tests/native/test_post_soak_diagnostics.py')
old_tests=importlib.util.module_from_spec(old_spec);old_spec.loader.exec_module(old_tests)
old_case=old_tests.RealRhPollingTests('test_integer_ages_can_exceed_one_ms_even_without_io_delay')
old_case.quantized=runs[0]
try:
 old_case.test_integer_ages_can_exceed_one_ms_even_without_io_delay()
 (a.build_dir/'original-regression.json').write_text(json.dumps({'passed':True,'method':'test_integer_ages_can_exceed_one_ms_even_without_io_delay','worst_ms':runs[0]['worst_live_recalc_ms']},indent=2)+'\n')
 print('PASS unchanged original 1.3ms regression assertion method',flush=True)
except Exception as error:
 failures.append({'name':'unchanged_original_regression','exception':repr(error)})
 (a.build_dir/'original-regression.json').write_text(json.dumps({'passed':False,'exception':repr(error)},indent=2)+'\n')
 print('FAIL unchanged original regression: '+repr(error),flush=True)
for i,phase in enumerate(phases):
 for delayed in (False,True):execute('diagnostic_phase_'+str(i)+'_delay_'+str(delayed),'diagnostic',phase,delayed)
for threshold in (125,254):
 for i,phase in enumerate(phases[:2]):
  for delayed in (False,True):execute('boundary_'+str(threshold)+'_phase_'+str(i)+'_delay_'+str(delayed),'diagnostic',phase,delayed,enter=threshold,exit_at=95,peak=threshold)
# Also exercise the unmodified real RH second-read clock on the final snapshot.
execute('diagnostic_stock_clock','diagnostic',phases[0],True,stock=True)
print(str(len(runs))+' cases, '+str(len(failures))+' failed; strict threshold unchanged')
sys.exit(1 if failures else 0)
