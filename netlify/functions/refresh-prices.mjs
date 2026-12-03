// Scheduled refresh for the "prices" job. The schedule is set in netlify.toml.
import { scheduledHandler } from '../../src/netlify.mjs';

export default scheduledHandler('prices');
