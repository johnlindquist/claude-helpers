#!/usr/bin/env bun

import { select, input, confirm } from "@inquirer/prompts";
import chalk from "chalk";
import ora from "ora";
import { spawn } from "child_process";
import { existsSync } from "fs";
import { Marked } from "marked";
import { markedTerminal } from "marked-terminal";
import ansiEscapes from "ansi-escapes";

import { getSessions, getSessionMessages } from "./src/sessions";
import { semanticSearch } from "./src/search";
import { listAgents, getAgent, buildAgentJson } from "./src/agents";
import {
  header,
  success,
  error,
  info,
  formatSession,
  formatSessionChoice,
  formatAgentChoice,
  formatSearchResult,
  formatAgent,
  highlight,
} from "./src/ui";
import type { Session, Agent } from "./src/types";

async function main() {
  const args = process.argv.slice(2);

  // Direct command shortcuts
  if (args[0] === "search" || args[0] === "s") {
    return searchCommand(args.slice(1).join(" ") || undefined);
  }
  if (args[0] === "sessions" || args[0] === "ls") {
    return sessionsCommand();
  }
  if (args[0] === "resume" || args[0] === "r") {
    return resumeCommand(args[1]);
  }
  if (args[0] === "agent" || args[0] === "a") {
    return agentCommand(args[1], args.slice(2).join(" ") || undefined);
  }
  if (args[0] === "agents") {
    return listAgentsCommand();
  }
  if (args[0] === "help" || args[0] === "-h" || args[0] === "--help") {
    return helpCommand();
  }

  // Interactive menu
  await interactiveMenu();
}

async function interactiveMenu() {
  console.log();
  console.log(chalk.bold.blue("  Claude Helpers"));
  console.log(chalk.dim("  Interactive tools for Claude Code sessions"));
  console.log();

  const action = await select({
    message: "What would you like to do?",
    choices: [
      {
        name: `${chalk.cyan("󰍉")} Search sessions`,
        value: "search",
        description: "Semantic search across your Claude history",
      },
      {
        name: `${chalk.green("󰋚")} Resume session`,
        value: "resume",
        description: "Continue a previous conversation",
      },
      {
        name: `${chalk.yellow("󰓾")} Browse sessions`,
        value: "sessions",
        description: "List and explore recent sessions",
      },
      {
        name: `${chalk.magenta("󰚩")} Launch agent`,
        value: "agent",
        description: "Start Claude with a specialized agent",
      },
      {
        name: `${chalk.dim("󰋖")} Help`,
        value: "help",
      },
    ],
  });

  switch (action) {
    case "search":
      return searchCommand();
    case "resume":
      return resumeCommand();
    case "sessions":
      return sessionsCommand();
    case "agent":
      return agentCommand();
    case "help":
      return helpCommand();
  }
}

async function searchCommand(initialQuery?: string) {
  header("Semantic Search");

  const query =
    initialQuery ||
    (await input({
      message: "Search query:",
      validate: (v) => (v.length > 0 ? true : "Enter a search query"),
    }));

  const days = await select({
    message: "Time range:",
    choices: [
      { name: "Last 1 day", value: 1 },
      { name: "Last 7 days", value: 7 },
      { name: "Last 30 days", value: 30 },
      { name: "Last 90 days", value: 90 },
      { name: "All time", value: 9999 },
    ],
  });

  const spinner = ora("Searching...").start();

  try {
    const results = await semanticSearch(query, { days, topK: 20 });
    spinner.stop();

    if (results.length === 0) {
      info("No matching sessions found.");
      return;
    }

    // Session selection loop with expand/preview option
    await sessionSelectionLoop(results, query);
  } catch (err) {
    spinner.stop();
    error(err instanceof Error ? err.message : "Search failed");
  }
}

async function sessionSelectionLoop(
  results: Array<{ session: Session; matchedContent: string; score: number }>,
  query?: string
) {
  const marked = new Marked(markedTerminal());

  while (true) {
    // Show clean, organized results list
    console.log();
    if (query) {
      console.log(
        chalk.bold.white(`  Search: `) + chalk.cyan(`"${query}"`) +
        chalk.dim(` • ${results.length} results`)
      );
    } else {
      console.log(chalk.dim(`  ${results.length} sessions`));
    }
    console.log(chalk.dim("  " + "─".repeat(56)));
    console.log();

    // Build clean choices with visual grouping
    const choices = results.map((r, i) => {
      const num = chalk.dim(`${(i + 1).toString().padStart(2)}.`);
      const project = chalk.yellow(r.session.project.padEnd(16).slice(0, 16));
      const time = chalk.dim(formatRelativeTime(r.session.modifiedAt).padEnd(8));
      const preview = truncateText(r.matchedContent, 40);

      return {
        name: `${num} ${project} ${time} ${preview}`,
        value: r,
      };
    });

    // Step 1: Select a session
    const selectedResult = await select({
      message: "Select session to preview:",
      choices,
      pageSize: 15,
    });

    // Step 2: Always expand/show full conversation immediately
    const action = await showConversationWithActions(selectedResult.session, marked);

    if (action === "back") {
      // Return to session list
      continue;
    }

    if (action === "resume") {
      resumeSession(selectedResult.session);
      return;
    }
  }
}

function formatRelativeTime(date: Date): string {
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffMins < 1) return "now";
  if (diffMins < 60) return `${diffMins}m`;
  if (diffHours < 24) return `${diffHours}h`;
  if (diffDays < 7) return `${diffDays}d`;
  if (diffDays < 30) return `${Math.floor(diffDays / 7)}w`;
  return date.toLocaleDateString();
}

function truncateText(text: string, length: number): string {
  const clean = text.replace(/\n/g, " ").replace(/\s+/g, " ").trim();
  if (clean.length <= length) return clean;
  return clean.slice(0, length - 1) + "…";
}

async function showConversationWithActions(
  session: Session,
  marked: Marked
): Promise<"resume" | "back"> {
  const spinner = ora("Loading conversation...").start();
  const messages = await getSessionMessages(session);
  spinner.stop();

  // Build the conversation content
  let content = "";
  content += chalk.bold.blue("━".repeat(60)) + "\n";
  content += chalk.bold.white(`  ${session.project}`) +
    chalk.dim(` • ${session.id.slice(0, 8)} • ${messages.length} messages`) + "\n";
  content += chalk.bold.blue("━".repeat(60)) + "\n\n";

  // Render each message
  for (const msg of messages) {
    const roleColor = msg.type === "user" ? chalk.green : chalk.blue;
    const roleName = msg.type === "user" ? "You" : "Claude";

    content += roleColor.bold(`┌─ ${roleName} ─────────────────────────────────────────`) + "\n";

    // Render markdown content
    const rendered = marked.parse(msg.content);
    const msgContent = typeof rendered === "string" ? rendered : await rendered;
    // Indent content slightly
    const indented = msgContent
      .split("\n")
      .map((line: string) => "│ " + line)
      .join("\n");
    content += indented + "\n";
    content += roleColor("└" + "─".repeat(50)) + "\n\n";
  }

  content += chalk.bold.blue("━".repeat(60)) + "\n";
  content += chalk.dim("\n  Press 'q' to go back, 'r' to resume\n");

  // Use less for scrollable viewing
  // -R preserves colors, -S chops long lines, +G starts at end (optional)
  const exitCode = await new Promise<number>((resolve) => {
    const less = spawn("less", ["-R", "-S", "--prompt=q=back, r=resume"], {
      stdio: ["pipe", "inherit", "inherit"],
    });

    less.stdin.write(content);
    less.stdin.end();

    less.on("close", (code) => {
      resolve(code ?? 0);
    });
  });

  // After less exits, ask what to do
  console.log();
  const action = await select({
    message: "What would you like to do?",
    choices: [
      { name: `${chalk.green("󰋚")} Resume this session`, value: "resume" as const },
      { name: `${chalk.dim("󰜺")} Back to list`, value: "back" as const },
    ],
  });

  return action;
}


async function sessionsCommand() {
  header("Recent Sessions");

  const spinner = ora("Loading sessions...").start();
  const sessions = await getSessions({ limit: 20, days: 30 });
  spinner.stop();

  if (sessions.length === 0) {
    info("No recent sessions found.");
    return;
  }

  await sessionActionLoop(sessions, "Recent Sessions");
}

async function sessionActionLoop(sessions: Session[], title: string) {
  const marked = new Marked(markedTerminal());

  while (true) {
    // Show clean header
    console.log();
    console.log(chalk.bold.white(`  ${title}`) + chalk.dim(` • ${sessions.length} sessions`));
    console.log(chalk.dim("  " + "─".repeat(56)));
    console.log();

    // Build clean choices
    const choices = sessions.map((s, i) => {
      const num = chalk.dim(`${(i + 1).toString().padStart(2)}.`);
      const project = chalk.yellow(s.project.padEnd(16).slice(0, 16));
      const time = chalk.dim(formatRelativeTime(s.modifiedAt).padEnd(8));
      const preview = truncateText(s.firstMessage, 40);

      return {
        name: `${num} ${project} ${time} ${preview}`,
        value: s,
      };
    });

    // Step 1: Select a session
    const selectedSession = await select({
      message: "Select session to preview:",
      choices,
      pageSize: 15,
    });

    // Step 2: Always expand/show full conversation immediately
    const action = await showConversationWithActions(selectedSession, marked);

    if (action === "back") {
      continue;
    }

    if (action === "resume") {
      resumeSession(selectedSession);
      return;
    }
  }
}

async function resumeCommand(sessionIdOrQuery?: string) {
  header("Resume Session");

  let session: Session;

  if (sessionIdOrQuery) {
    // Check if it's a UUID - need to find the full session
    if (
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
        sessionIdOrQuery
      )
    ) {
      const spinner = ora("Finding session...").start();
      const sessions = await getSessions({ limit: 1000, days: 365 });
      spinner.stop();

      const found = sessions.find((s) => s.id === sessionIdOrQuery);
      if (!found) {
        error(`Session not found: ${sessionIdOrQuery}`);
        return;
      }
      session = found;
    } else {
      // Treat as search query
      const spinner = ora("Searching...").start();
      try {
        const results = await semanticSearch(sessionIdOrQuery, {
          days: 30,
          topK: 5,
        });
        spinner.stop();

        if (results.length === 0) {
          error("No matching sessions found.");
          return;
        }

        session = await select({
          message: "Select session:",
          choices: results.map((r) => ({
            name: `${r.session.project} - ${r.matchedContent.slice(0, 50)}`,
            value: r.session,
          })),
        });
      } catch (err) {
        spinner.stop();
        error(err instanceof Error ? err.message : "Search failed");
        return;
      }
    }
  } else {
    // Interactive selection
    const spinner = ora("Loading sessions...").start();
    const sessions = await getSessions({ limit: 20, days: 14 });
    spinner.stop();

    if (sessions.length === 0) {
      info("No recent sessions found.");
      return;
    }

    session = await select({
      message: "Select session to resume:",
      choices: sessions.map((s) => ({
        name: formatSessionChoice(s).name,
        value: s,
      })),
    });
  }

  resumeSession(session);
}

function resumeSession(session: Session) {
  const dir = session.originalDir;

  if (!existsSync(dir)) {
    error(`Original directory no longer exists: ${dir}`);
    info(`Session was started in: ${session.projectPath}`);
    return;
  }

  success(`Resuming session ${highlight(session.id.slice(0, 8))}...`);
  info(`cd ${dir}`);

  launchClaude(["-r", session.id], dir);
}

async function agentCommand(agentName?: string, prompt?: string) {
  header("Launch Agent");

  const agents = listAgents();

  if (!agentName) {
    agentName = await select({
      message: "Select agent:",
      choices: agents.map((a) => formatAgentChoice(a)),
    });
  }

  const agent = getAgent(agentName);
  if (!agent) {
    error(`Unknown agent: ${agentName}`);
    info(`Available: ${agents.map((a) => a.name).join(", ")}`);
    return;
  }

  console.log();
  console.log(formatAgent(agent));
  console.log();

  if (!prompt) {
    prompt = await input({
      message: "Initial prompt (optional):",
    });
  }

  const json = buildAgentJson(agent);
  success(`Launching ${highlight(agent.name)} agent...`);

  const args = ["--agents", json];
  if (prompt) {
    args.push(prompt);
  }

  launchClaude(args);
}

async function listAgentsCommand() {
  header("Available Agents");

  const agents = listAgents();

  console.log();
  agents.forEach((a) => {
    console.log(formatAgent(a));
    console.log();
  });

  info(`Launch with: ${highlight("ch agent <name>")}`);
}

function helpCommand() {
  console.log();
  console.log(chalk.bold.blue("  Claude Helpers"));
  console.log();
  console.log(chalk.white("  Interactive tools for managing Claude Code sessions"));
  console.log();
  console.log(chalk.dim("  Usage:"));
  console.log(`    ${chalk.cyan("ch")}                    Interactive menu`);
  console.log(
    `    ${chalk.cyan("ch search")} ${chalk.dim("<query>")}    Semantic search sessions`
  );
  console.log(
    `    ${chalk.cyan("ch sessions")}           List recent sessions`
  );
  console.log(
    `    ${chalk.cyan("ch resume")} ${chalk.dim("[id|query]")} Resume a session`
  );
  console.log(
    `    ${chalk.cyan("ch agent")} ${chalk.dim("<name>")}      Launch with agent`
  );
  console.log(`    ${chalk.cyan("ch agents")}             List available agents`);
  console.log();
  console.log(chalk.dim("  Shortcuts:"));
  console.log(`    ${chalk.cyan("ch s")} = search`);
  console.log(`    ${chalk.cyan("ch r")} = resume`);
  console.log(`    ${chalk.cyan("ch a")} = agent`);
  console.log(`    ${chalk.cyan("ch ls")} = sessions`);
  console.log();
  console.log(chalk.dim("  Agents:"));
  listAgents().forEach((a) => {
    console.log(`    ${chalk.cyan(a.name.padEnd(12))} ${chalk.dim(a.description)}`);
  });
  console.log();
}

function launchClaude(args: string[], cwd?: string) {
  const proc = spawn("claude", args, {
    stdio: "inherit",
    shell: true,
    cwd: cwd || process.cwd(),
  });

  proc.on("error", (err) => {
    error(`Failed to launch claude: ${err.message}`);
  });
}

// Enter alternate screen buffer (like vim/less)
process.stdout.write(ansiEscapes.enterAlternativeScreen);
process.stdout.write(ansiEscapes.cursorTo(0, 0));

// Cleanup function to restore terminal
function cleanup() {
  process.stdout.write(ansiEscapes.exitAlternativeScreen);
}

// Handle various exit scenarios
process.on("exit", cleanup);
process.on("SIGINT", () => {
  cleanup();
  process.exit(0);
});
process.on("SIGTERM", () => {
  cleanup();
  process.exit(0);
});

main()
  .then(() => {
    cleanup();
  })
  .catch((err) => {
    cleanup();
    if (err.name !== "ExitPromptError") {
      console.error(err);
    }
    process.exit(1);
  });
