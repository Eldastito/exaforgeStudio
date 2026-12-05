import db from "./db.js";
import {createHash} from "node:crypto";
import {ChannelBindingService} from "./ChannelBindingService.js";
import {MessageProviderService} from "./MessageProviderService.js";
import {ExecutiveOwnerHistoryService} from "./ExecutiveOwnerHistoryService.js";
import {completedWeeks} from "./ExecutiveRetailWeeklyService.js";
import {logAuthEvent} from "./auditLog.js";

const NOTICE="Seu relatório executivo semanal está disponível. Acesse o ZapFlow pelo endereço que você já utiliza e consulte Inteligência Executiva > Memória Executiva.";
type Sender=(channelId:string,phone:string,text:string)=>Promise<string|undefined>;
type Config={organization_id:string;owner_id:string;phone_hash:string;enabled:number;enabled_at:string};
function ensure(){db.exec(`CREATE TABLE IF NOT EXISTS executive_owner_delivery_config (
 organization_id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,phone_hash TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0,enabled_at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS executive_owner_deliveries (
 organization_id TEXT NOT NULL,report_id TEXT NOT NULL,owner_id TEXT NOT NULL,channel_id TEXT NOT NULL,
 status TEXT NOT NULL,attempted_at TEXT NOT NULL,provider_message_id TEXT,
 PRIMARY KEY(organization_id,report_id));`);}
export function normalizeOwnerPhone(value:unknown):string|null{
 if(typeof value!=="string"||!/^[+\d\s().-]+$/.test(value))return null;
 const digits=value.replace(/\D/g,"");
 // Require explicit country code for this Brazil pilot. Never guess the number.
 return /^55[1-9][0-9]9?[0-9]{8}$/.test(digits)?digits:null;
}
const fingerprint=(phone:string)=>createHash("sha256").update(phone).digest("hex");
function ownerPhone(org:string,id:string){
 const row=db.prepare("SELECT phone FROM users WHERE organization_id=? AND id=? AND role='owner' AND global_status='active'").get(org,id) as {phone:string|null}|undefined;
 return normalizeOwnerPhone(row?.phone);
}
function config(org:string){return db.prepare("SELECT * FROM executive_owner_delivery_config WHERE organization_id=?").get(org) as Config|undefined;}
function channel(org:string){
 const d=ChannelBindingService.resolve(org,"gestao",{direction:"outbound"});
 // No legacy fallback or automatic provider switch. Cloud requires approved
 // proactive template support, which is intentionally not part of this slice.
 if(!d.ok||!d.channelId)return null;
 const binding=db.prepare("SELECT 1 FROM channel_feature_bindings WHERE organization_id=? AND feature_key='gestao' AND unit_id IS NULL AND outbound=1 AND execution_mode='auto' AND channel_id=?").get(org,d.channelId);
 if(!binding)return null;
 return db.prepare("SELECT id FROM channels WHERE organization_id=? AND id=? AND status='connected' AND provider IN ('evolution','evolution_go')").get(org,d.channelId) ? d.channelId:null;
}
export class ExecutiveOwnerDeliveryService {
 static get(org:string,actor:string){
  ensure();const c=config(org);const phone=ownerPhone(org,actor);
  if(!phone)return {enabled:false,configured:!!c&&c.enabled===1&&c.owner_id===actor,eligible:false,phoneSuffix:null,lastStatus:null,reason:"owner_phone_unavailable"};
  const last=db.prepare("SELECT status FROM executive_owner_deliveries WHERE organization_id=? AND owner_id=? ORDER BY attempted_at DESC LIMIT 1").get(org,actor) as {status:string}|undefined;
  return {enabled:!!c&&c.enabled===1&&c.owner_id===actor&&c.phone_hash===fingerprint(phone),configured:!!c&&c.enabled===1&&c.owner_id===actor,eligible:!!channel(org),phoneSuffix:phone.slice(-4),lastStatus:last?.status??null,reason:c&&c.owner_id!==actor&&c.enabled===1?"another_owner_configured":null};
 }
 static save(org:string,actor:string,input:unknown){
  ensure();if(!actor)throw new Error("Owner required");
  const p=ownerPhone(org,actor);
  const v=input as {enabled?:unknown;confirmPhoneSuffix?:unknown}|null;
  if(typeof v?.enabled!=="boolean")throw new Error("Invalid configuration");
  const old=config(org);
  if(old?.enabled===1&&old.owner_id!==actor)throw new Error("Another owner configured");
  if(v.enabled&&(!p||v.confirmPhoneSuffix!==p.slice(-4)||!channel(org)))throw new Error("Phone confirmation and management channel required");
  db.prepare(`INSERT INTO executive_owner_delivery_config(organization_id,owner_id,phone_hash,enabled,enabled_at)
   VALUES(?,?,?,?,?) ON CONFLICT(organization_id) DO UPDATE SET owner_id=excluded.owner_id,phone_hash=excluded.phone_hash,enabled=excluded.enabled,enabled_at=excluded.enabled_at`).run(org,actor,p?fingerprint(p):"",v.enabled?1:0,new Date().toISOString());
  logAuthEvent(org,actor,null,"EXECUTIVE_OWNER_DELIVERY_CONFIGURED",{enabled:v.enabled});
  return this.get(org,actor);
 }
 /** One attempt per report. Unknown network outcomes require human review;
  * never retry automatically after an ambiguous send. Generic text only. */
 static async pass(now=new Date(),send:Sender=(c,p,t)=>MessageProviderService.sendMessage(c,p,t,{feature:"gestao"})){
  ensure();
  const hour=Number(new Intl.DateTimeFormat("en-US",{timeZone:"America/Sao_Paulo",hour:"2-digit",hourCycle:"h23"}).format(now));
  if(hour<8||hour>=20)return {attempted:0};
  const rows=db.prepare(`SELECT c.* FROM executive_owner_delivery_config c JOIN organization_settings o ON o.organization_id=c.organization_id WHERE c.enabled=1 AND o.status='active'`).all() as Config[];
  const period=completedWeeks(now).current;
  let attempted=0;
  for(const c of rows){
   if(attempted>=20)break;
   try{
    const p=ownerPhone(c.organization_id,c.owner_id);
    if(!p||fingerprint(p)!==c.phone_hash)continue;
    const ch=channel(c.organization_id);if(!ch)continue;
    const schedule=db.prepare("SELECT 1 FROM executive_owner_schedule WHERE organization_id=? AND enabled=1 AND last_period_start=? AND last_status IN (\x27captured\x27,\x27already_recorded\x27)").get(c.organization_id,period.start);
    if(!schedule)continue;
    const report=ExecutiveOwnerHistoryService.list(c.organization_id,now).items.find(r=>r.period.start===period.start&&r.period.end===period.end&&r.createdAt>=c.enabled_at);
    if(!report)continue;
    // Revalidate integrity and expiry prior to attempting notification.
    if(!ExecutiveOwnerHistoryService.detail(c.organization_id,report.id))continue;
    const current=config(c.organization_id);
    if(!current||current.enabled!==1||current.owner_id!==c.owner_id||current.enabled_at!==c.enabled_at||current.phone_hash!==c.phone_hash)continue;
    const claim=db.prepare("INSERT INTO executive_owner_deliveries(organization_id,report_id,owner_id,channel_id,status,attempted_at) VALUES(?,?,?,?,?,?) ON CONFLICT(organization_id,report_id) DO NOTHING").run(c.organization_id,report.id,c.owner_id,ch,"attempting",now.toISOString());
    if(!claim.changes)continue;attempted++;
    let status="outcome_unknown",providerId:string|undefined;
    try{providerId=await send(ch,p,NOTICE);status=providerId?"provider_accepted":"outcome_unknown";}
    catch(e:any){if(typeof e?.code==="string"&&e.code.startsWith("outbound_blocked:"))status="blocked"; }
    db.prepare("UPDATE executive_owner_deliveries SET status=?,provider_message_id=? WHERE organization_id=? AND report_id=?").run(status,providerId||null,c.organization_id,report.id);
    logAuthEvent(c.organization_id,c.owner_id,report.id,"EXECUTIVE_OWNER_DELIVERY_ATTEMPT",{status});
   }catch{/* isolate tenant failures; do not log private report content or phone */}
  }
  return {attempted};
 }
}
