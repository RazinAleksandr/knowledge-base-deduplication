/** Entry point of the `helplint` CLI (run through cli/helplint.mjs, or `node cli/helplint.ts` on Node ≥ 22.18). */
import { main } from './run.ts';

const readStdin = async () => {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return s;
};

const code = await main(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  stdout: (s) => void process.stdout.write(s),
  stderr: process.stderr,
  stdoutIsTTY: process.stdout.isTTY,
  readStdin,
});
// Let stdout drain, then exit even if the ONNX runtime still holds native handles.
process.exitCode = code;
process.stdout.write('', () => process.exit(code));
