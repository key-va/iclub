export type BotCommands<T> = Record<string, (args: string) => Promise<T>>;

export async function sendOrRunCommand<T>(
	text: string,
	commands: BotCommands<T>,
	send: (message: string) => Promise<T>
): Promise<T> {
	const message = text.trim();
	if (!/^#bot\b/i.test(message)) return send(message);

	const [, name, args = ''] = /^#bot\s+(\S+)(?:\s+(.*))?$/i.exec(message) ?? [];
	const command = name?.toLowerCase();
	if (command && Object.prototype.hasOwnProperty.call(commands, command))
		return commands[command](args);

	const available = Object.keys(commands).map(key => '#bot ' + key);
	if (!available.length) throw new Error('No bot commands are available in this conversation.');
	throw new Error('Try ' + available.join(' or ') + '.');
}
