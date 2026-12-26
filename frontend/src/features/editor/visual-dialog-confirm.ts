import {nextTick,ref,type Ref} from 'vue'
import {askConfirm,ui} from './paper-store'
/** Native QA dialog must temporarily leave the top layer for the existing global ModalHost. */
export function useVisualDialogConfirm(dialog:Ref<HTMLDialogElement|undefined>,valid:()=>boolean,busy:()=>boolean){
 const confirming=ref(false)
 async function confirmAction(title:string,message:string,okText:string):Promise<boolean>{
  if(!valid()||confirming.value||busy()||ui.modal)return false
  const previous=document.activeElement as HTMLElement|null
  confirming.value=true
  if(dialog.value?.open)dialog.value.close()
  const answer=askConfirm(title,message,okText)
  await nextTick();document.querySelector<HTMLButtonElement>('.modal-mask:not(.hidden) .modal .mfoot button')?.focus()
  try{return await answer&&valid()}
  finally{
   confirming.value=false
   if(valid()){await nextTick();if(dialog.value&&!dialog.value.open)dialog.value.showModal();await nextTick();if(previous?.isConnected)previous.focus()}
  }
 }
 return {confirming,confirmAction}
}