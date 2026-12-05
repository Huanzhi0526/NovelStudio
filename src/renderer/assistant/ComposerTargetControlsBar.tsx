import { ArrowUp, Stop } from "@phosphor-icons/react";
import { ChannelTargetControls } from "../components/ChannelTargetControls";

export interface ComposerTargetControlsBarProps {
  busy: boolean;
  canSubmit: boolean;
  onStop: () => void;
  onSubmit: () => void;
}

export function ComposerTargetControlsBar({
  busy,
  canSubmit,
  onStop,
  onSubmit
}: ComposerTargetControlsBarProps) {
  return (
    <div className="ns-asst-composer-bar">
      <div className="ns-asst-composer-selectors">
        <ChannelTargetControls
          slot="assistant"
          compact
          placement="up"
          disabled={busy}
        />
      </div>

      <div className="ns-asst-composer-actions">
        {busy ? (
          <button
            type="button"
            className="ns-asst-send-circle-btn is-stop"
            onClick={onStop}
            title="停止生成"
            aria-label="停止生成"
          >
            <Stop size={13} weight="fill" />
          </button>
        ) : (
          <button
            type="button"
            className="ns-asst-send-circle-btn"
            disabled={!canSubmit}
            onClick={onSubmit}
            title="发送消息 (Enter)"
            aria-label="发送消息"
          >
            <ArrowUp size={15} weight="bold" />
          </button>
        )}
      </div>
    </div>
  );
}
