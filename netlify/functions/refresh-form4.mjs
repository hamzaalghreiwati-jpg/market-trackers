// Scheduled refresh for the "form4" job. The schedule is set in netlify.toml.
import { scheduledHandler } from '../../src/netlify.mjs';

export default scheduledHandler('form4');
