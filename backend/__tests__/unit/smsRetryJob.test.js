jest.mock('../../src/lib/prisma', () => ({
  smsLog: {
    findMany: jest.fn(),
  },
}));

jest.mock('../../src/services/NotificationService', () => ({
  dispatchSms: jest.fn(),
  getTemplates: jest.fn(),
}));

jest.mock('../../src/helpers/crypto', () => ({
  decryptPhone: jest.fn(() => '9876543210'),
}));

jest.mock('../../src/helpers/logger', () => ({
  info: jest.fn(),
  error: jest.fn(),
}));

jest.mock('node-cron', () => ({
  schedule: jest.fn(),
}));

const prisma = require('../../src/lib/prisma');
const { dispatchSms, getTemplates } = require('../../src/services/NotificationService');

const makeLog = (overrides = {}) => ({
  id: 'log-1',
  messageType: 'BOOKING',
  attemptCount: 1,
  status: 'FAILED',
  createdAt: new Date(Date.now() - 20 * 60 * 1000),
  appointment: {
    id: 'appt-1',
    patientName: 'Ravi Kumar',
    patientPhone: 'encrypted-phone',
    appointmentDate: new Date('2027-07-05'),
    slotTime: '14:00',
    doctor: { name: 'Dr. Arjun Mehta', department: { name: 'Cardiology' } },
  },
  ...overrides,
});

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.SMS_MAX_RETRY_ATTEMPTS;
  delete process.env.SMS_PENDING_TIMEOUT_MINUTES;

  getTemplates.mockResolvedValue({
    BOOKING: 'Dear {patientName}, appointment confirmed.',
    CANCELLATION: 'Dear {patientName}, appointment cancelled.',
    RESCHEDULING: 'Dear {patientName}, appointment rescheduled.',
  });
  dispatchSms.mockResolvedValue(undefined);
});

const { retryFailedSms } = require('../../src/jobs/smsRetryJob');

describe('smsRetryJob — retryFailedSms()', () => {
  describe('FAILED entry retry gate uses SMS_MAX_RETRY_ATTEMPTS', () => {
    test('default (SMS_MAX_RETRY_ATTEMPTS not set): uses lt 4 threshold', async () => {
      prisma.smsLog.findMany.mockResolvedValue([]);

      await retryFailedSms();

      const call = prisma.smsLog.findMany.mock.calls[0][0];
      const failedClause = call.where.OR.find((c) => c.status === 'FAILED');
      expect(failedClause.attemptCount.lt).toBe(4);
    });

    test('SMS_MAX_RETRY_ATTEMPTS=5: uses lt 5 threshold', async () => {
      process.env.SMS_MAX_RETRY_ATTEMPTS = '5';
      prisma.smsLog.findMany.mockResolvedValue([]);

      await retryFailedSms();

      const call = prisma.smsLog.findMany.mock.calls[0][0];
      const failedClause = call.where.OR.find((c) => c.status === 'FAILED');
      expect(failedClause.attemptCount.lt).toBe(5);
    });

    test('SMS_MAX_RETRY_ATTEMPTS=2: uses lt 2 threshold (1 retry)', async () => {
      process.env.SMS_MAX_RETRY_ATTEMPTS = '2';
      prisma.smsLog.findMany.mockResolvedValue([]);

      await retryFailedSms();

      const call = prisma.smsLog.findMany.mock.calls[0][0];
      const failedClause = call.where.OR.find((c) => c.status === 'FAILED');
      expect(failedClause.attemptCount.lt).toBe(2);
    });
  });

  describe('PENDING orphan recovery', () => {
    test('query includes a PENDING clause with createdAt cutoff', async () => {
      prisma.smsLog.findMany.mockResolvedValue([]);

      await retryFailedSms();

      const call = prisma.smsLog.findMany.mock.calls[0][0];
      expect(call.where.OR).toHaveLength(2);
      const pendingClause = call.where.OR.find((c) => c.status === 'PENDING');
      expect(pendingClause).toBeDefined();
      expect(pendingClause.createdAt.lt).toBeInstanceOf(Date);
    });

    test('PENDING cutoff is approximately now minus SMS_PENDING_TIMEOUT_MINUTES (default 10)', async () => {
      prisma.smsLog.findMany.mockResolvedValue([]);
      const before = Date.now() - 10 * 60 * 1000;

      await retryFailedSms();

      const after = Date.now() - 10 * 60 * 1000;
      const call = prisma.smsLog.findMany.mock.calls[0][0];
      const pendingClause = call.where.OR.find((c) => c.status === 'PENDING');
      const cutoff = pendingClause.createdAt.lt.getTime();
      expect(cutoff).toBeGreaterThanOrEqual(before - 200);
      expect(cutoff).toBeLessThanOrEqual(after + 200);
    });

    test('PENDING cutoff respects SMS_PENDING_TIMEOUT_MINUTES=5', async () => {
      process.env.SMS_PENDING_TIMEOUT_MINUTES = '5';
      prisma.smsLog.findMany.mockResolvedValue([]);
      const before = Date.now() - 5 * 60 * 1000;

      await retryFailedSms();

      const after = Date.now() - 5 * 60 * 1000;
      const call = prisma.smsLog.findMany.mock.calls[0][0];
      const pendingClause = call.where.OR.find((c) => c.status === 'PENDING');
      const cutoff = pendingClause.createdAt.lt.getTime();
      expect(cutoff).toBeGreaterThanOrEqual(before - 200);
      expect(cutoff).toBeLessThanOrEqual(after + 200);
    });

    test('recent PENDING entry would NOT be matched (cutoff is in the past)', async () => {
      const recentLog = makeLog({
        status: 'PENDING',
        attemptCount: 0,
        createdAt: new Date(),
      });
      prisma.smsLog.findMany.mockResolvedValue([]);

      await retryFailedSms();

      const call = prisma.smsLog.findMany.mock.calls[0][0];
      const pendingClause = call.where.OR.find((c) => c.status === 'PENDING');
      expect(recentLog.createdAt > pendingClause.createdAt.lt).toBe(true);
    });
  });

  describe('query structure', () => {
    test('query uses OR with both FAILED and PENDING clauses', async () => {
      prisma.smsLog.findMany.mockResolvedValue([]);

      await retryFailedSms();

      const call = prisma.smsLog.findMany.mock.calls[0][0];
      expect(call.where.OR).toHaveLength(2);
      expect(call.where.OR.some((c) => c.status === 'FAILED')).toBe(true);
      expect(call.where.OR.some((c) => c.status === 'PENDING')).toBe(true);
    });

    test('query limits to 20 entries per run', async () => {
      prisma.smsLog.findMany.mockResolvedValue([]);

      await retryFailedSms();

      const call = prisma.smsLog.findMany.mock.calls[0][0];
      expect(call.take).toBe(20);
    });
  });

  describe('dispatch behavior', () => {
    test('calls dispatchSms for each eligible FAILED log', async () => {
      prisma.smsLog.findMany.mockResolvedValue([makeLog(), makeLog({ id: 'log-2' })]);

      await retryFailedSms();

      expect(dispatchSms).toHaveBeenCalledTimes(2);
    });

    test('skips a log entry whose template type is not in templates', async () => {
      prisma.smsLog.findMany.mockResolvedValue([makeLog({ messageType: 'UNKNOWN_TYPE' })]);

      await retryFailedSms();

      expect(dispatchSms).not.toHaveBeenCalled();
    });
  });
});
