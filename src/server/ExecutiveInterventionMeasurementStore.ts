import db from "./db.js";
import type {evaluateInterventionMeasurement} from "./ExecutiveInterventionMeasurement.js";
export type Measurement=Omit<ReturnType<typeof evaluateInterventionMeasurement>,"kind">&{
 kind:"retrospective_owner_declaration"|"official_quota_comparison";target?:number;targetReached?:boolean|null;
};
type Key=[string,string,string,string,string];
export const hasInterventionMeasurements=()=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='executive_intervention_measurements'").get();
export function readInterventionMeasurement(key:Key,sequence:number){
 if(!hasInterventionMeasurements())return null;
 return db.prepare(`SELECT result, payload FROM executive_intervention_measurements
  WHERE organization_id=? AND mission_id=? AND responsible_id=? AND assigned_at=? AND started_at=? AND sequence=?`).get(...key,sequence) as {result:string;payload:string}|undefined??null;
}
export function insertInterventionMeasurement(key:Key,sequence:number,m:Measurement){
 db.exec(`CREATE TABLE IF NOT EXISTS executive_intervention_measurements(
 organization_id TEXT NOT NULL, mission_id TEXT NOT NULL, responsible_id TEXT NOT NULL, assigned_at TEXT NOT NULL, started_at TEXT NOT NULL,
 sequence INTEGER NOT NULL, metric TEXT NOT NULL, result TEXT NOT NULL, payload TEXT NOT NULL,
 PRIMARY KEY(organization_id,mission_id,responsible_id,assigned_at,started_at,sequence))`);
 db.prepare("INSERT INTO executive_intervention_measurements VALUES(?,?,?,?,?,?,?,?,?)").run(...key,sequence,m.metric,m.result,JSON.stringify(m));
}
export function decodeInterventionMeasurement(payload:string):Measurement{
 return JSON.parse(payload) as Measurement;
}
