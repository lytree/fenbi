import {nextTick,onMounted,onBeforeUnmount,watch,type Ref} from 'vue'
/** Enhance the existing modal hosts; no second dialog or focus trap library. */
export function useConfirmationFocus(dialog:Ref<HTMLElement|null>,isConfirm:()=>boolean){
  let origin:HTMLElement|null=null,lastExternal:HTMLElement|null=null,seq=0,restoreTimer:ReturnType<typeof setTimeout>|undefined
  const remember=(e:FocusEvent)=>{const target=e.target;if(target instanceof HTMLElement&&target!==document.body&&!dialog.value?.contains(target))lastExternal=target}
  onMounted(()=>document.addEventListener('focusin',remember,true))
  const restore=()=>{const target=origin;origin=null;if(!target?.isConnected)return;const focus=()=>{if(!isConfirm()&&target.isConnected&&!target.matches(':disabled'))target.focus({preventScroll:true})};focus();if(target.matches(':disabled'))restoreTimer=setTimeout(focus,0)}
  watch(isConfirm,async open=>{const n=++seq;if(open){origin=document.activeElement instanceof HTMLElement&&document.activeElement!==document.body?document.activeElement:lastExternal;await nextTick();if(n===seq&&isConfirm())dialog.value?.querySelector<HTMLElement>('[data-confirm-cancel]')?.focus({preventScroll:true})}else{await nextTick();if(n===seq)restore()}},{immediate:true})
  onBeforeUnmount(()=>{seq++;restore();clearTimeout(restoreTimer);document.removeEventListener('focusin',remember,true)})
  return (e:KeyboardEvent)=>{
    if(!isConfirm()||e.key!=='Tab'||!dialog.value)return false
    const choices=Array.from(dialog.value.querySelectorAll<HTMLElement>('button:not(:disabled),[tabindex="0"]')).filter(x=>x.isConnected)
    if(!choices.length){e.preventDefault();return true}
    const first=choices[0]!,last=choices.at(-1)!,focused=document.activeElement
    if(e.shiftKey&&(focused===first||!dialog.value.contains(focused))){e.preventDefault();last.focus();return true}
    if(!e.shiftKey&&(focused===last||!dialog.value.contains(focused))){e.preventDefault();first.focus();return true}
    return false
  }
}