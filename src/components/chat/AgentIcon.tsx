import MaskIcon from "@/components/MaskIcon";

/** The agent & sub-agent icon (`public/agent.svg`), masked so it inherits `currentColor` cleanly across light and dark themes. */
const AgentIcon = ({ size = 20 }: { size?: number }) => (
  <MaskIcon src="/agent.svg" size={size} />
);

export default AgentIcon;
