export interface Project {
  id: string;
  name: string;
  description: string;
  emoji: string;
  color: string;
  bg: string;
  stack: string[];
  dir: string;
  defaultPort: number | null;
  apiPort: number | null;
  category: string;
  startCmd: string;
  deployable: boolean;
  portless: boolean; // true = no HTTP port (e.g. Telegram bots)
  archived: boolean; // hidden from the main dashboard, shown under Archived
  userCreated?: boolean;
  createdAt?: string;
  // Runtime state (from server)
  running: boolean;
  url: string | null;
  status: 'stopped' | 'starting' | 'running' | 'error';
  external: boolean; // running but not started by the launcher
}

export interface AgentTemplate {
  id: string;
  name: string;
  emoji: string;
  category: string;
  color: string;
  description: string;
  tags: string[];
  slashCommand: string;
  modelTier?: string;
  assignedProjects?: string[];
}


