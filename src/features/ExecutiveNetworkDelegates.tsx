import React,{useEffect,useRef,useState} from "react";
import {apiFetch,currentOrgId} from "@/src/lib/api";
import {Button} from "@/src/components/ui/button";
import type {ExecutiveNetworkDelegationService as S} from "@/src/server/ExecutiveNetworkDelegationService";
const endpoint="/api/executive/owner-interventions/network-delegates";
type Snapshot=ReturnType<typeof S.list>;
export function ExecutiveNetworkDelegates({orgId,allowed,onChange}:{orgId:string;allowed:()=>boolean;onChange:()=>void}){
 const [data,setData]=useState<Snapshot|null>(null),[open,setOpen]=useState(false),[draft,setDraft]=useState<string|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState("");
 const request=useRef<AbortController|null>(null);
 const permitted=()=>allowed()&&currentOrgId()===orgId;
 useEffect(()=>()=>request.current?.abort(),[orgId]);
 async function invoke(id?:string,enabled?:boolean){
  if(!permitted()||request.current)return;
  const c=new AbortController();request.current=c;setBusy(true);setError("");
  try{
   if(id){
    const r=await apiFetch(endpoint+"/"+encodeURIComponent(id),{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({enabled,confirm:true}),signal:c.signal});
    if(!r.ok)throw Error("Não foi possível confirmar a alteração.");
    if(!c.signal.aborted&&permitted()){setDraft(null);onChange();}
   }
   const r=await apiFetch(endpoint,{cache:"no-store",signal:c.signal});
   const next=await r.json().catch(()=>null) as Snapshot|null;
   if(!r.ok||!Array.isArray(next?.items))throw Error("Autorizações indisponíveis.");
   if(!c.signal.aborted&&permitted())setData(next);
  }catch(e){if(!c.signal.aborted&&permitted()){setData(null);setError(e instanceof Error?e.message:"Falha na consulta.");}}
  finally{if(request.current===c){request.current=null;setBusy(false);}}
 }
 if(!permitted())return null;
 return <section className="rounded border border-zinc-700 p-3 space-y-2">
  <Button size="sm" variant="outline" onClick={()=>{setOpen(!open);if(!open)void invoke();}}>{open?"Fechar autorizações":"Autorizações da rede"}</Button>
  {open&&<><p className="text-xs text-zinc-400">Só o proprietário e administradores centrais autorizados sem lotação podem receber intervenções da rede.</p>
  {error&&<p role="alert" className="text-sm text-red-300">{error}</p>}
  {busy&&<p role="status" className="text-xs">Atualizando autorizações...</p>}
  {data?.truncated&&<p className="text-xs">Lista limitada a 500 administradores.</p>}
  {data?.items.length===0&&<p className="text-sm">Nenhum administrador ativo.</p>}
  {data?.items.map(p=><div key={p.id} className="flex items-center gap-2 flex-wrap text-sm">
    <span>{p.name||"Administrador sem nome"}: {p.storeRestricted?"Lotado em loja; escopo de rede bloqueado":p.granted?"Autorizado":"Não autorizado"}</span>
    <Button size="sm" variant="outline" disabled={busy||p.storeRestricted&&!p.granted} onClick={()=>{if(draft===p.id)void invoke(p.id,!p.granted);else setDraft(p.id);}}>{draft===p.id?"Confirmar alteração":p.granted?"Revogar":"Autorizar"}</Button>
    {draft===p.id&&<Button size="sm" variant="ghost" disabled={busy} onClick={()=>setDraft(null)}>Cancelar</Button>}
  </div>)}</>}
 </section>;
}
