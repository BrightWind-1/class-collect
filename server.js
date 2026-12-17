'use strict';

const { createService } = require('./src/app');

async function main() {
  const service = createService();
  const address = await service.listen();
  const host = service.cfg.host === '0.0.0.0' || service.cfg.host === '::' ? '127.0.0.1' : service.cfg.host;
  console.log('班级收集箱已启动：http://' + host + ':' + address.port + '/');
  console.log('管理后台：http://' + host + ':' + address.port + '/admin');
  console.log('数据目录：' + service.cfg.dataDir);
  let stopping = false;
  const stop = async () => {
    if (stopping) return; stopping = true;
    try { await service.close(); } catch (error) { console.error(error); }
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((error) => {
  console.error('启动失败：' + (error && error.message ? error.message : error));
  process.exit(1);
});
