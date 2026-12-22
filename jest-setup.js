// Jest setup provided by Grafana scaffolding
import './.config/jest-setup';
import { setImmediate } from 'timers';

// Without setImmediate, the scheduler of React uses a MessageChannel, which keeps Jest open after the last test.
Object.assign(global, { setImmediate });
