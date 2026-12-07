import fs from 'node:fs';
const rules = fs.readFileSync(new URL('../helper/lib/otp.mjs', import.meta.url), 'utf8').replace(/^export /gm, '')
  + '\n' + fs.readFileSync(new URL('../native/mac/Rules.js', import.meta.url), 'utf8');
fs.writeFileSync(process.argv[2], 'let embeddedRules = ##"""\n' + rules + '\n"""##\n');
