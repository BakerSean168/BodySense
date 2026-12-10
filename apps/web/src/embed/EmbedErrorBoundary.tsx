import { Component, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/Button";

/** Keep a render or lazy-chunk failure inside its panel, not a blank iframe. */
export class EmbedErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="body-plugin-render-error" role="alert">
        <AlertTriangle size={24} aria-hidden="true" />
        <h2>BodySense 页面加载异常</h2>
        <p>页面暂时无法显示，可以重试或切换其他业务页面。</p>
        <Button type="button" onClick={() => this.setState({ failed: false })}>
          <RotateCcw size={16} aria-hidden="true" />
          重试页面
        </Button>
      </div>
    );
  }
}
