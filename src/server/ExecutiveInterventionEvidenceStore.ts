import db from "./db.js";
import {createHash,randomUUID} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
export const maxEvidenceBytes=1024*1024;
export const maxEvidenceFiles=2;
const orgBudget=64*1024*1024;
type Key=[string,string,string,string,string];
type Evidence={name:string;mediaType:string;data:Buffer;sha256:string};
type EvidenceMeta={id:string;name:string;mediaType:string;size:number;sha256:string};
type InputFile={buffer:Buffer;originalname:string;mimetype:string};
const execute=promisify(execFile);
export const executiveEvidenceEnabled=()=>process.env.EXECUTIVE_EVIDENCE_UPLOAD_ENABLED==="true";
const table=()=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executive_intervention_attachments'").get();
const hash=(x:Buffer)=>createHash("sha256").update(x).digest("hex");
const png=Buffer.from([137,80,78,71,13,10,26,10]);
export function inspectExecutiveEvidence(file:InputFile):Evidence{
 const b=file.buffer;
 if(!Buffer.isBuffer(b)||b.length<12||b.length>maxEvidenceBytes)throw Error("EVIDENCE_INVALID");
 const ext=file.originalname.split(".").at(-1)?.toLowerCase();
 const name=file.originalname.replace(/[^A-Za-z0-9._ -]/g,"_").trim();
 if(!name||name.length>120||name.startsWith(".")||/[\\/\u0000-\u001f\u007f]/.test(file.originalname))throw Error("EVIDENCE_INVALID");
 const allowed=(ext==="pdf"&&file.mimetype==="application/pdf"&&b.subarray(0,5).equals(Buffer.from("%PDF-")))||
 ((ext==="jpg"||ext==="jpeg")&&file.mimetype==="image/jpeg"&&b[0]===255&&b[1]===216&&b[2]===255&&b[b.length-2]===255&&b[b.length-1]===217)||
 (ext==="png"&&file.mimetype==="image/png"&&b.subarray(0,8).equals(png)&&b.subarray(12,16).equals(Buffer.from("IHDR"))&&b.subarray(-8,-4).equals(Buffer.from("IEND")));
 if(!allowed)throw Error("EVIDENCE_INVALID");
 return {name,mediaType:file.mimetype,data:b,sha256:hash(b)};
}
let scansInFlight=0;
export async function scanExecutiveEvidence(items:Evidence[]){
 if(!executiveEvidenceEnabled()||scansInFlight>=2)throw Error("EVIDENCE_UNAVAILABLE");
 scansInFlight++;
 let dir:string|undefined;
 try{
  dir=await mkdtemp(join(tmpdir(),"exec-evidence-"));
  for(const [i,e] of items.entries()){
   const p=join(dir,String(i));
   await writeFile(p,e.data,{mode:0o600,flag:"wx"});
   try{await execute("clamscan",["--no-summary","--alert-encrypted=yes","--alert-exceeds-max=yes","--",p],{timeout:15000,maxBuffer:65536});}
   catch(err){if((err as {code?:unknown}).code===1)throw Error("EVIDENCE_INVALID");throw Error("EVIDENCE_UNAVAILABLE");}
  }
 }finally{
  scansInFlight--;
  if(dir)await rm(dir,{recursive:true,force:true}).catch(()=>{});
 }
 return items;
}
const keyColumns=["organization_id","mission_id","responsible_id","assigned_at","started_at"];
const where=keyColumns.map(c=>c+"=?").join(" AND ");
export function executiveEvidenceForDelivery(key:Key,sequence:number){
 if(!table())return [];
 return db.prepare(`SELECT id,name,media_type AS mediaType,size,sha256 FROM executive_intervention_attachments WHERE ${where} AND sequence=? ORDER BY position`).all(...key,sequence) as EvidenceMeta[];
}
export function executiveEvidenceDownload(key:Key,id:string){
 if(!table()||!/^[0-9a-f-]{36}$/.test(id))return null;
 const row=db.prepare(`SELECT a.name,a.media_type AS mediaType,a.size,a.sha256,a.payload
 FROM executive_intervention_attachments a WHERE ${keyColumns.map(c=>"a."+c+"=?").join(" AND ")} AND a.id=?
 AND EXISTS(SELECT 1 FROM executive_intervention_delivery_events d WHERE d.organization_id=a.organization_id AND d.mission_id=a.mission_id
 AND d.responsible_id=a.responsible_id AND d.assigned_at=a.assigned_at AND d.started_at=a.started_at AND d.sequence=a.sequence AND d.kind='submitted')`).get(...key,id) as (Omit<EvidenceMeta,"id">&{payload:Buffer})|undefined;
 return row&&row.payload.length===row.size&&hash(row.payload)===row.sha256?row:null;
}
export function sameExecutiveEvidence(key:Key,sequence:number,items:Evidence[]){
 const existing=executiveEvidenceForDelivery(key,sequence);
 return existing.length===items.length&&existing.every((e,i)=>e.name===items[i].name&&e.mediaType===items[i].mediaType&&e.sha256===items[i].sha256);
}
export function attachExecutiveEvidence(key:Key,sequence:number,items:Evidence[]){
 if(!items.length)return;
 if(items.length>maxEvidenceFiles||!executiveEvidenceEnabled())throw Error("EVIDENCE_UNAVAILABLE");
 db.exec(`CREATE TABLE IF NOT EXISTS executive_intervention_attachments(
  organization_id TEXT NOT NULL,mission_id TEXT NOT NULL,responsible_id TEXT NOT NULL,assigned_at TEXT NOT NULL,started_at TEXT NOT NULL,
  sequence INTEGER NOT NULL,position INTEGER NOT NULL,id TEXT NOT NULL UNIQUE,name TEXT NOT NULL,media_type TEXT NOT NULL,size INTEGER NOT NULL,sha256 TEXT NOT NULL,payload BLOB NOT NULL,
  PRIMARY KEY(organization_id,mission_id,responsible_id,assigned_at,started_at,sequence,position))`);
 const usage=db.prepare("SELECT COALESCE(SUM(size),0) AS bytes FROM executive_intervention_attachments WHERE organization_id=?").get(key[0]) as {bytes:number};
 if(usage.bytes+items.reduce((n,e)=>n+e.data.length,0)>orgBudget)throw Error("EVIDENCE_QUOTA");
 const save=db.prepare("INSERT INTO executive_intervention_attachments VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)");
 items.forEach((e,i)=>save.run(...key,sequence,i,randomUUID(),e.name,e.mediaType,e.data.length,e.sha256,e.data));
}
