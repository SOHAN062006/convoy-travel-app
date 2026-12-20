import { MessageSquare, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { formatChatTimestamp, type TripChatMessage } from '../lib/tripVoice.ts';

export interface TripChatPanelProps {
  messages: TripChatMessage[];
  currentUserId: string | null;
  connected: boolean;
  disabled?: boolean;
  onSendMessage: (text: string) => Promise<{ ok: boolean; errorMessage?: string }>;
}

export function TripChatPanel({
  messages,
  currentUserId,
  connected,
  disabled = false,
  onSendMessage,
}: TripChatPanelProps) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || sending || disabled) return;

    setSending(true);
    setSendError(null);
    const result = await onSendMessage(text);
    setSending(false);

    if (!result.ok) {
      setSendError(result.errorMessage ?? 'Could not send message.');
      return;
    }
    setDraft('');
  };

  return (
    <section
      aria-label="Trip chat"
      data-testid="trip-chat-panel"
      className="flex h-[300px] flex-col rounded-[24px] border border-[#2A3038] bg-[#1B1F26] p-5 lg:h-auto lg:min-h-[300px] lg:flex-1"
    >
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#2A3038]">
        <h2 className="inline-flex items-center gap-2 font-display text-lg font-semibold text-[#F2F4F7]">
          <MessageSquare className="h-4 w-4 text-[#5B8DEF]" strokeWidth={1.75} />
          <span>Trip chat</span>
        </h2>
        <span className="text-xs text-[#6E7787] tabular-nums">
          {messages.length === 1 ? '1 message' : `${messages.length} messages`}
        </span>
      </div>

      <div
        ref={scrollContainerRef}
        role="log"
        aria-live="polite"
        aria-label="Trip chat messages"
        className="mt-3 flex-1 space-y-2.5 overflow-y-auto pr-1"
      >
        {messages.length === 0 ? (
          <div className="flex h-full items-center justify-center text-center text-xs text-[#6E7787]">
            No messages yet. Share a quick update with everyone in this trip.
          </div>
        ) : (
          messages.map((msg) => {
            const isYou = Boolean(currentUserId && msg.userId === currentUserId);
            return (
              <div
                key={msg.id}
                data-testid="chat-message"
                className={`flex flex-col ${isYou ? 'items-end' : 'items-start'}`}
              >
                <div className="mb-1 flex items-center gap-1.5 text-[11px] text-[#6E7787]">
                  <span className={isYou ? 'font-medium text-[#FF9B73]' : 'font-medium text-[#98A2B3]'}>
                    {isYou ? 'You' : msg.displayName}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{formatChatTimestamp(msg.createdAt)}</span>
                </div>
                <p
                  className={`max-w-[85%] break-words rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${
                    isYou
                      ? 'bg-[#FF7A45]/15 text-[#F2F4F7] border border-[#FF7A45]/35'
                      : 'bg-[#12151A] text-[#F2F4F7] border border-[#2A3038]'
                  }`}
                >
                  {msg.text}
                </p>
              </div>
            );
          })
        )}
      </div>

      {sendError && (
        <p role="alert" className="mt-2 text-xs text-[#FF9B73]">
          {sendError}
        </p>
      )}

      <form onSubmit={(e) => void handleSubmit(e)} className="mt-3 flex items-center gap-2">
        <label htmlFor="trip-chat-input" className="sr-only">
          Send a message to this trip
        </label>
        <input
          id="trip-chat-input"
          type="text"
          value={draft}
          maxLength={500}
          disabled={disabled || !connected}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={
            disabled
              ? 'Chat paused for this trip'
              : connected
                ? 'Message everyone in this trip…'
                : 'Connecting to chat…'
          }
          className="h-11 min-w-0 flex-1 rounded-full border border-[#2A3038] bg-[#12151A] px-4 text-sm text-[#F2F4F7] placeholder-[#6E7787] focus:border-[#5B8DEF] focus:outline-none disabled:opacity-55"
        />
        <button
          type="submit"
          disabled={disabled || !connected || sending || draft.trim().length === 0}
          aria-label="Send message"
          className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#FF7A45] px-4 text-sm font-semibold text-[#12151A] whitespace-nowrap transition-colors hover:bg-[#FF8F61] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
        >
          <Send className="h-4 w-4 shrink-0" strokeWidth={2} />
          <span className="hidden sm:inline">Send</span>
        </button>
      </form>
    </section>
  );
}
