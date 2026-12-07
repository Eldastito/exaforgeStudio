import {Router} from "express";
import multer from "multer";
import {executiveEvidenceEnabled,inspectExecutiveEvidence,maxEvidenceBytes,maxEvidenceFiles,scanExecutiveEvidence} from "../ExecutiveInterventionEvidenceStore.js";
import {sendExecutiveInterventionEvidence} from "../ExecutiveInterventionEvidenceAccess.js";
import type {AuthRequest} from "../middleware/auth.js";
import {ExecutiveAssignedInterventionService as Assigned} from "../ExecutiveAssignedInterventionService.js";
import {ExecutiveInterventionReceiptService as Receipt} from "../ExecutiveInterventionReceiptService.js";
import {ExecutiveInterventionExecutionService as Execution} from "../ExecutiveInterventionExecutionService.js";
import {ExecutiveInterventionProgressService as Progress} from "../ExecutiveInterventionProgressService.js";
import {ExecutiveInterventionDeliveryCycle as Delivery} from "../ExecutiveInterventionDeliveryCycle.js";
const router=Router();
const evidenceUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:maxEvidenceBytes,files:maxEvidenceFiles,fields:1,fieldSize:8192,parts:maxEvidenceFiles+2}}).array("evidence",maxEvidenceFiles);
// Mounted only on protectedApi: verified JWT/cookie, tenant and session guards.
// Identity is derived exclusively from the authenticated request, never parameters.
function handleError(res:any,e:unknown){
 if(e instanceof Error&&e.message==="ACTIVE_USER_REQUIRED")return res.status(403).json({error:"Acesso indisponível para este usuário."});
 return res.status(500).json({error:"Consulta de intervenções indisponível."});
}
router.use((_req,res,next)=>{res.setHeader("Cache-Control","private, no-store");next();});
router.get("/",(req:AuthRequest,res):any=>{
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string"||!actor)return res.status(401).json({error:"Unauthorized"});
 try{return res.json({...Assigned.list(req.organizationId,actor),evidenceEnabled:executiveEvidenceEnabled()});}
 catch(e:unknown){return handleError(res,e);}
});
router.get("/:id",(req:AuthRequest,res):any=>{
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string"||!actor)return res.status(401).json({error:"Unauthorized"});
 try{
  const item=Assigned.detail(req.organizationId,actor,String(req.params.id));
  return item?res.json(item):res.status(404).json({error:"Intervenção indisponível."});
 }catch(e:unknown){return handleError(res,e);}
});
router.post("/:id/acknowledge",(req:AuthRequest,res):any=>{
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string"||!actor)return res.status(401).json({error:"Unauthorized"});
 try{
  const result=Receipt.acknowledge(req.organizationId,actor,String(req.params.id),req.body);
  return res.status(result.created?201:200).json(result);
 }catch(e:unknown){
  const code=e instanceof Error?e.message:"";
  if(code==="INVALID_CONFIRMATION")return res.status(400).json({error:"Confirme expressamente o recebimento."});
  if(code==="INTERVENTION_NOT_FOUND")return res.status(404).json({error:"Intervenção indisponível."});
  if(code==="INTERVENTION_CLOSED"||code==="ASSIGNMENT_CHANGED")return res.status(409).json({error:"Atualize a consulta: a atribuição mudou ou foi encerrada."});
  return handleError(res,e);
 }
});
router.post("/:id/start",(req:AuthRequest,res):any=>{
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string"||!actor)return res.status(401).json({error:"Unauthorized"});
 try{
  const result=Execution.start(req.organizationId,actor,String(req.params.id),req.body);
  return res.status(result.created?201:200).json(result);
 }catch(e:unknown){
  const code=e instanceof Error?e.message:"";
  if(code==="INVALID_START_CONFIRMATION")return res.status(400).json({error:"Confirme o início e informe a versão da atribuição."});
  if(code==="INTERVENTION_NOT_FOUND")return res.status(404).json({error:"Intervenção indisponível."});
  if(code==="RECEIPT_REQUIRED")return res.status(409).json({error:"Confirme o recebimento antes de iniciar."});
  if(["INTERVENTION_CLOSED","ASSIGNMENT_CHANGED","INVALID_RECEIPT","INVALID_EXECUTION_STATE"].includes(code))return res.status(409).json({error:"A atribuição ou seu estado mudou. Atualize a consulta antes de iniciar."});
  return handleError(res,e);
 }
});
router.post("/:id/progress",(req:AuthRequest,res):any=>{
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string"||!actor)return res.status(401).json({error:"Unauthorized"});
 try{
  const result=Progress.record(req.organizationId,actor,String(req.params.id),req.body);
  return res.status(result.created?201:200).json(result);
 }catch(e:unknown){
  const code=e instanceof Error?e.message:"";
  if(code==="INVALID_PROGRESS_UPDATE")return res.status(400).json({error:"Informe uma atualização válida e confirme expressamente o registro."});
  if(code==="INTERVENTION_NOT_FOUND")return res.status(404).json({error:"Intervenção indisponível."});
  if(["INTERVENTION_CLOSED","ASSIGNMENT_CHANGED","EXECUTION_START_REQUIRED","EXECUTION_START_CHANGED","INVALID_EXECUTION_STATE","PROGRESS_REQUEST_CONFLICT","PROGRESS_VERSION_CONFLICT","INVALID_PROGRESS_TRANSITION","INVALID_PROGRESS_TIME","PROGRESS_LIMIT_REACHED"].includes(code))return res.status(409).json({error:"Não foi possível registrar a atualização no estado atual. Consulte a intervenção novamente."});
  return handleError(res,e);
 }
});
router.post("/:id/delivery",(req:AuthRequest,res):any=>{
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string"||!actor)return res.status(401).json({error:"Unauthorized"});
 try{const r=Delivery.record(req.organizationId,actor,String(req.params.id),req.body,false);return res.status(r.created?201:200).json(r);}
 catch(e:unknown){const code=e instanceof Error?e.message:"";if(code==="DELIVERY_INVALID")return res.status(400).json({error:"Informe uma entrega válida."});if(["DELIVERY_UNAVAILABLE","DELIVERY_CONFLICT"].includes(code))return res.status(409).json({error:"Entrega indisponível no estado atual."});return handleError(res,e);}
});
router.post("/:id/delivery-with-evidence",(req:AuthRequest,res):any=>{
 const actor=req.user?.userId||req.user?.id, org=req.organizationId, mission=String(req.params.id);
 if(!org||typeof actor!=="string"||!actor)return res.status(401).json({error:"Unauthorized"});
 if(!executiveEvidenceEnabled())return res.status(503).json({error:"Anexos indisponíveis nesta instalação."});
 try{
  const d=Assigned.detail(org,actor,mission);
  if(!d?.startedAt||d.missionStatus!=="ready"||d.progress?.blocked)return res.status(404).json({error:"Intervenção indisponível."});
 }catch(e){return handleError(res,e);}
 return evidenceUpload(req,res,async error=>{
  if(error)return res.status(400).json({error:"Envie até dois anexos PDF, JPEG ou PNG de até 1 MiB cada."});
  try{
   let input:unknown;
   try{input=JSON.parse(req.body?.delivery);}catch{return res.status(400).json({error:"Informe uma entrega válida."});}
   const files=Array.isArray(req.files)?req.files:[];
   if(!files.length)return res.status(400).json({error:"Escolha pelo menos um anexo."});
   const accepted=await scanExecutiveEvidence(files.map(inspectExecutiveEvidence));
   const result=Delivery.record(org,actor,mission,input,false,accepted);
   return res.status(result.created?201:200).json(result);
  }catch(e){
   const code=e instanceof Error?e.message:"";
   if(code==="EVIDENCE_UNAVAILABLE")return res.status(503).json({error:"Verificação de arquivos indisponível. Nenhum anexo foi gravado."});
   if(code==="EVIDENCE_INVALID"||code==="DELIVERY_INVALID")return res.status(400).json({error:"Evidência ou entrega inválida."});
   if(code==="EVIDENCE_QUOTA")return res.status(409).json({error:"Limite de armazenamento de evidências atingido."});
   if(code==="DELIVERY_UNAVAILABLE"||code==="DELIVERY_CONFLICT")return res.status(409).json({error:"Entrega indisponível no estado atual."});
   return handleError(res,e);
  }
 });
});
router.get("/:id/evidence/:evidenceId",(req:AuthRequest,res):any=>{
 const actor=req.user?.userId||req.user?.id;
 if(!req.organizationId||typeof actor!=="string"||!actor)return res.status(401).json({error:"Unauthorized"});
 try{return sendExecutiveInterventionEvidence(req.organizationId,actor,String(req.params.id),String(req.params.evidenceId),false,res);}
 catch(e){return handleError(res,e);}
});
export default router;
