import Messages from "@/components/chat/Messages";
import InputBox from "@/components/prompt/InputBox";

// The chat. The provider and the top bar live in layout.tsx and are shared with the pages that come next (scheduled actions, agents).
export default function Page() {
  return (
    <main className="container">
      <Messages />

      {/* Pinned to the bottom-center of the window; Messages keeps its own bottom padding equal to this box's height */}
      <div className="input-box-container">
        <InputBox />
      </div>
    </main>
  );
}
