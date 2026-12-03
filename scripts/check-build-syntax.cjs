const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('acorn');

function checkBuildSyntax(directory, ecmaVersion) {
  const root = path.resolve(directory);
  const files = [];
  const errors = [];
  function visit(folder) {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const filename = path.join(folder, entry.name);
      if (entry.isDirectory()) visit(filename);
      else if (entry.isFile() && entry.name.endsWith('.js')) files.push(filename);
    }
  }
  visit(root);
  if (!files.length) throw new Error(`No JavaScript found in ${root}`);
  for (const filename of files.sort()) {
    try {
      parse(fs.readFileSync(filename, 'utf8'), { ecmaVersion, sourceType: 'script' });
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      errors.push({
        file: path.relative(root, filename).split(path.sep).join('/'),
        line: error.loc.line,
        column: error.loc.column,
        message: error.message,
      });
    }
  }
  return { count: files.length, errors };
}

if (require.main === module) {
  try {
    const target = process.argv[2];
    if (target !== 'weapp' && target !== 'h5') throw new Error('Expected a weapp or h5 build');
    // WeChat upload rejects optional chaining; Safari 14 cannot parse native class fields.
    const ecmaVersion = target === 'weapp' ? 2019 : 2021;
    const result = checkBuildSyntax(path.resolve(__dirname, '../dist', target), ecmaVersion);
    if (result.errors.length) {
      for (const error of result.errors) {
        console.error(`${error.file}:${error.line}:${error.column} ${error.message}`);
      }
      process.exitCode = 1;
    } else {
      console.log(`${target} syntax check passed: ${result.count} JavaScript files (ES${ecmaVersion}).`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { checkBuildSyntax };
