export interface Session {
  id: string;
  project: string;
  projectPath: string;
  originalDir: string;  // The actual filesystem path where session was started
  filePath: string;
  firstMessage: string;
  messageCount: number;
  modifiedAt: Date;
}

export interface SessionMessage {
  type: "user" | "assistant";
  content: string;
  timestamp?: string;
}

export interface JsonlEntry {
  type: string;
  sessionId?: string;
  timestamp?: string;
  message?: {
    role: string;
    content: string | Array<{ type: string; text?: string }>;
  };
}

export interface SearchResult {
  session: Session;
  matchedContent: string;
  score: number;
  query?: string;  // The original search query for context
}

export interface Agent {
  name: string;
  description: string;
  prompt: string;
  tools: string[];
}
