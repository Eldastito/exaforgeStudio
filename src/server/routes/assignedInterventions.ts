import {Router} from "express";
import type {AuthRequest} from "../middleware/auth.js";
import {ExecutiveAssignedInterventionService as Assigned} from "../ExecutiveAssignedInterventionService.js";
const router=Router();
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
 try{return res.json(Assigned.list(req.organizationId,actor));}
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
export default router;
