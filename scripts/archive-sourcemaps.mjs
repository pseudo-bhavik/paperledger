import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve('dist');
const releaseId = (process.env.VITE_RELEASE_ID || 'build-local-beta1').replace(/[^a-zA-Z0-9._-]/g, '_');
const archiveRoot = path.resolve('.private-sourcemaps', releaseId);

function findMapFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findMapFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.js.map')) out.push(full);
  }
  return out;
}

const maps = findMapFiles(distDir);
if (maps.length > 0) {
  fs.mkdirSync(archiveRoot, { recursive: true });
  for (const full of maps) {
    const rel = path.relative(distDir, full);
    const dest = path.join(archiveRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(full, dest);
    fs.unlinkSync(full);
  }
  console.log(`Archived and removed ${maps.length} .js.map file(s) -> .private-sourcemaps/${releaseId}/`);
} else {
  console.log('No .js.map files found in dist/.');
}

// Hard release gate: fail the build if ANY .js.map file remains anywhere in dist/
const remaining = findMapFiles(distDir);
if (remaining.length > 0) {
  console.error('BUILD FAILED: .js.map files still present in dist/:', remaining);
  process.exit(1);
}
