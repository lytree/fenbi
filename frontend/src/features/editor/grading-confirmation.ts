import {askConfirm} from './paper-store'
/** Use the same accessible modal host in editor, learning client and desktop WebView. */
export function confirmGradingAction(message:string,title='确认操作',okText='确认继续'):Promise<boolean>{
  return askConfirm(title,message,okText)
}