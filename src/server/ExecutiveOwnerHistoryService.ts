import db from "./db.js";
import { randomUUID,createHash } from "node:crypto";
import { ExecutiveOwnerReportService } from "./ExecutiveOwnerReportService.js";
import { composeOwnerPdf, composeOwnerPdfLayout, ExecutiveOwnerPdfService } from "./ExecutiveOwnerPdfService.js";
import { ReportPdfService } from "./ReportPdfService.js";
import { logAuthEvent } from "./auditLog.js";

type Report=ReturnType<typeof ExecutiveOwnerReportService.read>;
type Pdf=ReturnType<typeof composeOwnerPdf>;
type Stored={id:string;created_at:string;created_by:string|null;period_start:string;period_end:string;expires_at:string;schema_version:number;sha256:string;payload_json:string};
const RETENTION_DAYS=180;
const hash=(s:string)=>createHash("sha256").update(s,"utf8").digest("hex");
const meta=(r:Stored)=>({id:r.id,createdAt:r.created_at,period:{start:r.period_start,end:r.period_end},expiresAt:r.expires_at,schemaVersion:r.schema_version});

/** Private, owner-only read model. Do NOT store the raw report (seller names,
 * customer/contact details, raw signal payloads). Store the minimized PDF
 * projection and structured findings without person IDs.
 * Lazy additive table creation avoids altering the central db initializer.
 * Nothing is captured from a GET; only explicit authorized POST saves. */
export function projectOwnerHistory(r:Report) {
  const pdf = composeOwnerPdf(r);
  return {pdf,layout:composeOwnerPdfLayout(r,pdf),findings:r.diagnosis.findings.map(f=>({code:f.code,storeId:f.storeId,priority:f.priority,observation:f.observation})),period:r.retailWeekly.periods.current,generatedAt:r.generatedAt};
}
type Payload=ReturnType<typeof projectOwnerHistory>;
export function recurringFindings(current:Payload,previous:Payload) {
  // Adjacent completed periods only. No claim of worsening or causal impact.
  const next=new Date(previous.period.end+"T00:00:00Z");next.setUTCDate(next.getUTCDate()+1);
  if(next.toISOString().slice(0,10)!==current.period.start)return [];
  const keys=new Set(previous.findings.map(f=>JSON.stringify([f.code,f.storeId])));
  return current.findings.filter(f=>keys.has(JSON.stringify([f.code,f.storeId]))).map(f=>({...f,interpretation:"registered_in_two_adjacent_periods"}));
}
function ensureTable(){
  db.exec(`CREATE TABLE IF NOT EXISTS executive_owner_history (
    id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, created_by TEXT,
    created_at TEXT NOT NULL, period_start TEXT NOT NULL, period_end TEXT NOT NULL,
    expires_at TEXT NOT NULL, schema_version INTEGER NOT NULL,
    sha256 TEXT NOT NULL, payload_json TEXT NOT NULL,
    UNIQUE(organization_id,period_start,period_end)
  );
  CREATE INDEX IF NOT EXISTS idx_executive_owner_history_org ON executive_owner_history(organization_id,created_at DESC);`);
}
function assertOrg(orgId:string){if(typeof orgId!=="string"||!orgId.trim())throw new Error("Organization required");}
export class ExecutiveOwnerHistoryService {
  static capture(orgId:string,actorId:string|null){
    assertOrg(orgId);ensureTable();
    const now=new Date();
    const payload=projectOwnerHistory(ExecutiveOwnerReportService.read(orgId));
    const encoded=JSON.stringify(payload);
    if(Buffer.byteLength(encoded)>2_000_000)throw new Error("Report exceeds history limit");
    const id=randomUUID(),expires=new Date(now.getTime()+RETENTION_DAYS*86400000).toISOString();
    const p=payload.period;
    const result=db.prepare(`INSERT INTO executive_owner_history
      (id,organization_id,created_by,created_at,period_start,period_end,expires_at,schema_version,sha256,payload_json)
      VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(organization_id,period_start,period_end) DO NOTHING`).run(id,orgId,actorId,now.toISOString(),p.start,p.end,expires,1,hash(encoded),encoded);
    const row=db.prepare("SELECT * FROM executive_owner_history WHERE organization_id=? AND period_start=? AND period_end=? AND expires_at>?").get(orgId,p.start,p.end,now.toISOString()) as Stored|undefined;
    if(!row)throw new Error("History unavailable");
    if(result.changes)logAuthEvent(orgId,actorId,id,"EXECUTIVE_OWNER_HISTORY_CREATED",{period:p});
    return {...meta(row),created:result.changes>0};
  }
  static list(orgId:string,now=new Date()){
    assertOrg(orgId);ensureTable();
    const rows=db.prepare("SELECT id,created_at,period_start,period_end,expires_at,schema_version FROM executive_owner_history WHERE organization_id=? AND expires_at>? ORDER BY period_start DESC LIMIT 52").all(orgId,now.toISOString()) as Stored[];
    return {items:rows.map(meta),retentionDays:RETENTION_DAYS,retentionStatus:"access_expiry_only"};
  }
  private static read(orgId:string,id:string,now=new Date()){
    assertOrg(orgId);ensureTable();
    const row=db.prepare("SELECT * FROM executive_owner_history WHERE organization_id=? AND id=? AND expires_at>?").get(orgId,id,now.toISOString()) as Stored|undefined;
    if(!row)return null;
    if(row.schema_version!==1||hash(row.payload_json)!==row.sha256)throw new Error("History integrity failure");
    return {row,payload:JSON.parse(row.payload_json) as Payload};
  }
  static detail(orgId:string,id:string){
    const entry=this.read(orgId,id);if(!entry)return null;
    const previous=db.prepare("SELECT id FROM executive_owner_history WHERE organization_id=? AND period_end<? AND expires_at>? ORDER BY period_end DESC LIMIT 1").get(orgId,entry.row.period_start,new Date().toISOString()) as {id:string}|undefined;
    const older=previous?this.read(orgId,previous.id):null;
    return {...meta(entry.row),findings:entry.payload.findings,recurring:older?recurringFindings(entry.payload,older.payload):[],limitations:["Recorrência identifica achados registrados, não prova persistência nem resultado de intervenção.","Histórico imutável por semana; captura manual ou agendada, sem retroatividade.","Expiração bloqueia acesso; purga física ainda não automatizada."]};
  }
  static async pdf(orgId:string,id:string):Promise<Buffer|null>{
    const entry=this.read(orgId,id);if(!entry)return null;
    if (entry.payload.layout?.version === 1) return ExecutiveOwnerPdfService.renderLayout(orgId, entry.payload.layout, true);
    const pdf:Pdf=entry.payload.pdf;
    return ReportPdfService.renderSimplePdf(orgId,{...pdf,subtitle:pdf.subtitle+" | Arquivo histórico - conteúdo preservado; PDF renderizado hoje"});
  }
}
