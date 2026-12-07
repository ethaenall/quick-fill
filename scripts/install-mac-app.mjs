// Replace the entire verified bundle so an upgrade cannot leave deleted
// resources or old executables inside the new signature.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const [source, target, expected] = process.argv.slice(2);
function verify(bundle) {
  execFileSync('/usr/bin/codesign', ['--verify','--deep','--strict','-R=identifier "' + expected + '"',bundle]);
}
verify(source);
const dir = fs.mkdtempSync(path.join(path.dirname(target), '.quickfill-install-'));
const staged = path.join(dir, 'new.app'), previous = path.join(dir, 'previous.app');
let cleanup = true;
try {
  execFileSync('/usr/bin/ditto', [source,staged]);
  verify(staged);
  if (fs.existsSync(target)) {
    verify(target);
    fs.renameSync(target,previous);
  }
  try { fs.renameSync(staged,target); }
  catch (error) {
    if (fs.existsSync(previous)) {
      try { fs.renameSync(previous,target); }
      catch { cleanup = false; throw new Error('Previous bundle preserved at ' + previous, {cause:error}); }
    }
    throw error;
  }
} finally { if (cleanup) fs.rmSync(dir,{recursive:true,force:true}); }
