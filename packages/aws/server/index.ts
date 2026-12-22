import { createExtension } from '@atlas-cmdb/extension-sdk/server';
import { discover } from './discover.js';

createExtension({ jobs: { discover } }).listen();
