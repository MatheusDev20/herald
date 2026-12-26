import { CONFIG, type Config } from '@herald/shared/config';
import { createApi } from './create-api.js';

const app = await createApi();
await app.listen(app.get<Config>(CONFIG).PORT, '127.0.0.1');
