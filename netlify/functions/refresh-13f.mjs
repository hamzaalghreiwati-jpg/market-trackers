// Scheduled refresh for the "13f" job. The schedule is set in netlify.toml.
import { scheduledHandler } from '../../src/netlify.mjs';

export default scheduledHandler('13f');
