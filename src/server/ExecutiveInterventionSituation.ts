/** Read-only situation for the executive workflow. It never changes Mission OS status. */
type Facts={
 approved:boolean;
 needsReview?:boolean;
 closed?:boolean;
 missionStatus:string;
 acknowledgedAt:string|null;
 startedAt:string|null;
 progress:{blocked:boolean}|null;
 delivery:{state:string}|null;
};
export function executiveInterventionSituation(f:Facts){
 if(f.needsReview||f.missionStatus==="unavailable")return "review_required";
 if(f.closed)return "closed_unverified";
 if(!f.approved)return "awaiting_approval";
 if(f.missionStatus!=="ready")return "approved_other_state";
 if(!f.startedAt)return f.acknowledgedAt?"acknowledged":"delegated";
 if(!f.acknowledgedAt||!f.progress||!f.delivery)return "review_required";
 switch(f.delivery.state){
  case "submitted":return f.progress.blocked?"review_required":"awaiting_validation";
  case "validated":return f.progress.blocked?"review_required":"validated";
  case "impact_assessed":return f.progress.blocked?"review_required":"outcome_assessed";
  case "correction_requested":return f.progress.blocked?"blocked":"correction_requested";
  case "not_submitted":return f.progress.blocked?"blocked":"in_progress";
  default:return "review_required";
 }
}
export type ExecutiveInterventionSituation=ReturnType<typeof executiveInterventionSituation>;
export function hasExecutionDeadline(s:ExecutiveInterventionSituation){
 return s==="delegated"||s==="acknowledged"||s==="in_progress"||s==="blocked"||s==="correction_requested";
}
