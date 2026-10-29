import type { CommandForm, SlashCommand } from './types.js';

/** The form a typed argument selects: the subcommand's own, else the generic one, else the bare one. */
export function commandForm(command: SlashCommand, argument = ''): CommandForm | undefined {
  const forms = command.forms ?? [];
  const bare = forms.find(form => form.match === 'bare');
  if (!argument.trim()) return bare;
  const sub = argument.trim().split(/\s+/)[0]!.toLocaleLowerCase();
  return forms.find(form => typeof form.match === 'object' && form.match.sub.toLocaleLowerCase() === sub)
    ?? forms.find(form => form.match === 'other')
    ?? bare;
}

/** Whether the composer menu should list it. Terminal and dialog rows stay typed-only. */
export function commandOffered(command: SlashCommand): boolean {
  if ((command.visibility ?? 'offered') !== 'offered') return false;
  const bare = command.forms?.find(form => form.match === 'bare');
  return !bare || (bare.interaction !== 'terminal' && bare.interaction !== 'dialog');
}

export interface TypedCommand { command: SlashCommand; argument: string }

/** A message that is exactly `/name [argument]`, never prose that merely mentions a command. */
export function parseTypedCommand(commands: readonly SlashCommand[], text: string): TypedCommand | null {
  const match = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return null;
  const name = match[1]!.toLocaleLowerCase();
  const command = commands.find(row => row.name.toLocaleLowerCase() === name);
  return command ? { command, argument: (match[2] ?? '').trim() } : null;
}
