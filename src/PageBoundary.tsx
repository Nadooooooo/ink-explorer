import {Component,type ErrorInfo,type ReactNode} from "react";
import ErrorState from "./ErrorState";
import {message,type Locale} from "./i18n";

/**
 * Keeps a failure inside the page. Without it React removes the whole document,
 * header and menu included. A new document also brings the files of the current
 * release, so retrying reloads instead of asking again for a file that is gone.
 */
export class PageBoundary extends Component<{children:ReactNode;page?:string},{failed:boolean;page?:string}> {
  state={failed:false,page:this.props.page};
  static getDerivedStateFromError() { return {failed:true}; }
  // Another page starts afresh; the same one keeps its state.
  static getDerivedStateFromProps(props:{page?:string},state:{page?:string}) { return props.page===state.page ? null : {failed:false,page:props.page}; }
  componentDidCatch(error:Error,info:ErrorInfo) { console.error("Page unavailable",error,info.componentStack); }
  render() {
    if(!this.state.failed)return this.props.children;
    return <ErrorState t={key=>message(document.documentElement.lang as Locale,key)} error="requestFailed" onRetry={()=>location.reload()}/>;
  }
}
