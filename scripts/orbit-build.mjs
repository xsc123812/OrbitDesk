import {spawnSync} from "node:child_process";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

// Keep Next file tracing away from Windows profile compatibility junctions.
const env={...process.env,NEXT_TELEMETRY_DISABLED:"1"};
if(process.platform==="win32"){
  env.HOME=env.USERPROFILE=mkdtempSync(join(tmpdir(),"orbit-build-"));
}
const result=spawnSync(process.execPath,["node_modules/next/dist/bin/next","build"],{stdio:"inherit",env});
if(result.error) throw result.error;
process.exitCode=result.status??1;
