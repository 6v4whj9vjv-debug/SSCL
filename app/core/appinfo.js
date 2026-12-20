'use strict';

// 版本号只在这里读一次 package.json，避免各处硬编码后忘记同步
const pkg = require('../../package.json');

const VERSION = pkg.version || '0.0.0';
const NAME = pkg.productName || 'SSCL';

module.exports = {
  VERSION,
  NAME,
  UA: `${NAME}/${VERSION}`,
};
