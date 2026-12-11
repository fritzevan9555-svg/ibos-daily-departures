import { realpathSync } from 'node:fs';
import { jakartaDate, validateDate } from './dates.mjs';
import { formatLiveReport, getLiveDepartures } from './live-departures.mjs';
import { startLiveMcp } from './live-mcp.mjs';

const usage = 'Usage: node ibos.mjs report [YYYY-MM-DD] | mcp';

export async function runLiveReport(args, read = getLiveDepartures) {
  if (args.length > 1) throw new Error(usage);
  const date = validateDate(args[0] ?? jakartaDate());
  return formatLiveReport(await read(date));
}

async function main([command, ...args]) {
  if (command === 'report') {
    process.stdout.write(await runLiveReport(args));
  } else if (command === 'mcp' && args.length === 0) {
    try {
      startLiveMcp();
    } catch {
      throw new Error('Could not start the iBOS daily departures MCP server.');
    }
  } else {
    throw new Error(usage);
  }
}

if (import.meta.main ?? (process.argv[1] && import.meta.filename === realpathSync(process.argv[1]))) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
