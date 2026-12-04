import db from "./db.js";
import { completedWeeks } from "./ExecutiveRetailWeeklyService.js";
import { ExecutiveOwnerHistoryService } from "./ExecutiveOwnerHistoryService.js";
import { logAuthEvent } from "./auditLog.js";

type Config={enabled:boolean;weekday:number;hour:number;minute:number};
const DEFAULT:Config={enabled:false,weekday:1,hour:8,minute:0};
const TZ="America/Sao_Paulo";
function ensureTable(){db.exec(`CREATE TABLE IF NOT EXISTS executive_owner_schedule (
 organization_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0,
 weekday INTEGER NOT NULL DEFAULT 1, hour INTEGER NOT NULL DEFAULT 8, minute INTEGER NOT NULL DEFAULT 0,
 updated_at TEXT NOT NULL, updated_by TEXT,
 last_period_start TEXT, last_success_at TEXT, last_attempt_at TEXT, last_status TEXT
);`);}
export function validateOwnerSchedule(input:unknown):Config {
 if(!input||typeof input!=="object")throw new Error("Configuração inválida");
 const c=input as Record<string,unknown>;
 if(typeof c.enabled!=="boolean"||typeof c.weekday!=="number"||!Number.isInteger(c.weekday)||c.weekday<1||c.weekday>7||
 typeof c.hour!=="number"||!Number.isInteger(c.hour)||c.hour<0||c.hour>23||
 typeof c.minute!=="number"||!Number.isInteger(c.minute)||c.minute<0||c.minute>59)throw new Error("Configuração inválida");
 return {enabled:c.enabled,weekday:c.weekday,hour:c.hour,minute:c.minute};
}
/** Due within the current civil week only; catch up later in that week.
 * No backfill of older snapshots, and no exact-minute SLA. */
export function ownerScheduleDue(config:Config,now:Date,lastPeriodStart:string|null){
 if(!config.enabled)return false;
 const p=completedWeeks(now).current;
 if(lastPeriodStart===p.start)return false;
 const parts=new Intl.DateTimeFormat("en-US",{timeZone:TZ,weekday:"short",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now);
 const get=(k:string)=>parts.find(x=>x.type===k)?.value;
 const weekday=["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].indexOf(get("weekday")||"")+1;
 const minute=Number(get("hour"))*60+Number(get("minute"));
 return weekday>config.weekday||(weekday===config.weekday&&minute>=config.hour*60+config.minute);
}
type Row={organization_id:string;enabled:number;weekday:number;hour:number;minute:number;last_period_start:string|null;last_success_at:string|null;last_attempt_at:string|null;last_status:string|null};
const configOf=(r:Row):Config=>({enabled:r.enabled===1,weekday:r.weekday,hour:r.hour,minute:r.minute});
export class ExecutiveOwnerScheduleService {
 static get(orgId:string){
  ensureTable();
  const r=db.prepare("SELECT * FROM executive_owner_schedule WHERE organization_id=?").get(orgId) as Row|undefined;
  return {...(r?configOf(r):DEFAULT),timezone:TZ,lastPeriodStart:r?.last_period_start??null,lastSuccessAt:r?.last_success_at??null,lastStatus:r?.last_status??null};
 }
 static save(orgId:string,actorId:string|null,input:unknown){
  if(!orgId?.trim())throw new Error("Organization required");
  const c=validateOwnerSchedule(input);ensureTable();
  db.prepare(`INSERT INTO executive_owner_schedule(organization_id,enabled,weekday,hour,minute,updated_at,updated_by)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(organization_id) DO UPDATE SET enabled=excluded.enabled,weekday=excluded.weekday,hour=excluded.hour,minute=excluded.minute,updated_at=excluded.updated_at,updated_by=excluded.updated_by`).run(orgId,c.enabled?1:0,c.weekday,c.hour,c.minute,new Date().toISOString(),actorId);
  logAuthEvent(orgId,actorId,null,"EXECUTIVE_OWNER_SCHEDULE_UPDATED",c);
  return this.get(orgId);
 }
 /** Existing scheduler calls this once per hourly tick. History has a unique
  * tenant/week key, so repeated captures do not create duplicate reports.
  * A durable 30-minute attempt claim limits retries across concurrent ticks. */
 static pass(now=new Date()){
  ensureTable();
  const rows=db.prepare(`SELECT s.* FROM executive_owner_schedule s JOIN organization_settings o ON o.organization_id=s.organization_id
    WHERE s.enabled=1 AND o.status='active' ORDER BY COALESCE(s.last_attempt_at,'')`).all() as Row[];
  const period=completedWeeks(now).current;const stamp=now.toISOString();
  const cutoff=new Date(now.getTime()-30*60*1000).toISOString();
  let attempted=0;
  for(const r of rows){
   if(attempted>=20)break;
   if(!ownerScheduleDue(configOf(r),now,r.last_period_start))continue;
   // Do not capture a different week if the scheduler crossed midnight while running.
   if(completedWeeks().current.start!==period.start)break;
   const claim=db.prepare(`UPDATE executive_owner_schedule SET last_attempt_at=?,last_status='processing' WHERE organization_id=? AND enabled=1 AND (last_period_start IS NULL OR last_period_start<>?) AND (last_attempt_at IS NULL OR last_attempt_at<=?)`).run(stamp,r.organization_id,period.start,cutoff);
   if(!claim.changes)continue;attempted++;
   try{
    const captured=ExecutiveOwnerHistoryService.capture(r.organization_id,null);
    if(captured.period.start!==period.start||captured.period.end!==period.end)throw new Error("Period changed");
    db.prepare("UPDATE executive_owner_schedule SET last_period_start=?,last_success_at=?,last_status=? WHERE organization_id=? AND last_attempt_at=?").run(period.start,new Date().toISOString(),captured.created?"captured":"already_recorded",r.organization_id,stamp);
   }catch{
    db.prepare("UPDATE executive_owner_schedule SET last_status='failed' WHERE organization_id=? AND last_attempt_at=?").run(r.organization_id,stamp);
   }
  }
  return {attempted};
 }
}
