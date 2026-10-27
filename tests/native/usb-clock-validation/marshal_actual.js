// Execute actual RH Marshal method, without constructing DOM or a server.
const fs=require('fs'),vm=require('vm');
const input=JSON.parse(fs.readFileSync(0,'utf8'));
const context={self:{race:{marshal_type:0,history_values:input.values,history_times:input.times,enter_at:input.enter,exit_at:input.exit,start_time:0,race_format:{unlimited_time:true,start_delay_max:0,race_time_sec:999999}},start_thresh_lower_amount:0,start_thresh_lower_duration:0,min_first_crossing_ms:0,min_lap_behavior:false,min_lap_ms:0}};
vm.createContext(context);
vm.runInContext(fs.readFileSync(process.argv[2],'utf8')+'\nRHMarshal.prototype.processRXData.call({});',context);
process.stdout.write(JSON.stringify(context.self.race.calc_result));
