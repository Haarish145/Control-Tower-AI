import nodemailer from 'nodemailer'
import { getAdminEmailConfiguration } from './admin-workflow-reminders.js'

export async function sendAdminWorkflowReminder(reminder, env = process.env) {
  const configuration = getAdminEmailConfiguration(env)
  if (!configuration.configured) {
    throw new Error(configuration.error)
  }

  const { recipients, ...transportConfiguration } = configuration
  const transporter = nodemailer.createTransport({
    ...transportConfiguration,
    requireTLS: !configuration.secure,
    tls: { rejectUnauthorized: true },
  })

  try {
    const result = await transporter.sendMail({
      from: configuration.from,
      to: recipients,
      subject: `[CONTROLTOWER] ${reminder.title}`,
      text: [
        reminder.message,
        '',
        `Workflow: ${reminder.workflow}`,
        `Request: ${reminder.requestID}`,
        `Reminder: ${reminder.reminderNumber}`,
        '',
        'Review the Administrator Operations page for details.',
      ].join('\n'),
    })
    if (result.rejected?.length) {
      throw new Error(`SMTP rejected ${result.rejected.length} administrator recipient(s)`)
    }
  } finally {
    transporter.close()
  }
}
