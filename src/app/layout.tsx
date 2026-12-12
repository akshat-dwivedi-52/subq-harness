import type { Metadata } from "next";
import { Geist, Geist_Mono, Inter, Libre_Baskerville } from "next/font/google";
import { ChatProvider } from "@/components/chat/ChatProvider";
import DeliveryPills from "@/components/DeliveryPills";
import Rail from "@/components/Rail";
import Sidebar from "@/components/sidebar/Sidebar";
import { SIDEBAR_INIT_SCRIPT } from "@/lib/sidebar";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import "@/styles/theme.css";
import "@/styles/chat.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });
const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});
// The typeface of the name "SubQ Harness" (the same one genesis uses for its wordmark).
const libreBaskerville = Libre_Baskerville({
  variable: "--font-libre-baskerville",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "SubQ Harness",
  description:
    "An agentic harness for SubQ: long-context chat today, scheduled actions, multi-agent orchestration, tools, deep research and web search next.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${inter.variable} ${geistSans.variable} ${geistMono.variable} ${libreBaskerville.variable}`}
    >
      <head>
        {/* Before the first paint: the remembered theme goes on <html>, so a dark page never flashes white */}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: the text is a constant of this app (src/lib/theme.ts), never user input */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        {/* Same idea for the sidebar: its remembered open/closed state goes on <html>, so a closed sidebar never flashes open */}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: the text is a constant of this app (src/lib/sidebar.ts), never user input */}
        <script dangerouslySetInnerHTML={{ __html: SIDEBAR_INIT_SCRIPT }} />
      </head>
      <body suppressHydrationWarning>
        {/* One live connection for the whole app, so later pages (scheduled actions, agents) share the conversation */}
        <ChatProvider>
          <Rail />
          <Sidebar />
          {/* The page, on its card. */}
          <div className="stage">
            {/* A pill when a scheduled action delivers, on any page */}
            <DeliveryPills />
            {children}
          </div>
        </ChatProvider>
      </body>
    </html>
  );
}
