import { useState } from 'react';
import LegalPage, { LegalSection, LegalList, LegalLink } from '../../components/common/LegalPage';
import TurnstileWidget from '../../components/common/TurnstileWidget';
import { submitContactEnquiry } from '../../services/api';
import { buildWhatsAppUrl } from '../../utils/whatsapp';
import toast from 'react-hot-toast';
import { FiSend, FiCheckCircle } from 'react-icons/fi';

export default function Contact() {
  const [form, setForm] = useState({ name: '', phone: '', email: '', message: '' });
  const [turnstileToken, setTurnstileToken] = useState('');
  const [resetSignal, setResetSignal] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const turnstileActive = Boolean((import.meta.env?.VITE_TURNSTILE_SITE_KEY || '').trim());

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (turnstileActive && !turnstileToken) {
      toast.error('Please complete the security verification check.');
      return;
    }
    setSubmitting(true);
    try {
      await submitContactEnquiry({
        ...form,
        ...(turnstileToken ? { turnstileToken } : {})
      });
      setSubmitted(true);
      setForm({ name: '', phone: '', email: '', message: '' });
      toast.success('Enquiry sent! We will respond shortly.');
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to send enquiry');
      setResetSignal((n) => n + 1);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <LegalPage
      title="Contact & Grievance Redressal"
      updated="26 November 2026"
      intro="We are here to help with orders, deliveries, refunds, privacy requests and any other complaint. You can reach us through any of the channels below."
    >
      <LegalSection title="1. Contact Ganesh Trades">
        <LegalList
          items={[
            'Phone / WhatsApp: +91 80104 12539',
            'Email: info@ganeshtrades.com',
            'Address: Ganesh Trades, Main Market, Local',
            'Hours: Monday to Saturday, 10:00 AM to 6:00 PM IST'
          ]}
        />
        <p>
          For order-specific issues, please keep your order number ready. You can also message us on{' '}
          <a
            href={buildWhatsAppUrl('Hi Ganesh Trades!')}
            target="_blank"
            rel="noopener noreferrer"
            className="text-mint-600 dark:text-mint-400 font-semibold hover:underline"
          >
            WhatsApp
          </a>.
        </p>

        <div className="mt-4 p-4 sm:p-5 rounded-2xl border border-slate-200 dark:border-navy-700 bg-slate-50/70 dark:bg-navy-950/60 space-y-3">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Send a Message or Wholesale Enquiry
          </h3>
          {submitted ? (
            <div className="flex items-start gap-2.5 p-3 rounded-xl bg-mint-500/10 border border-mint-500/30 text-mint-700 dark:text-mint-300 text-sm">
              <FiCheckCircle className="w-5 h-5 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">Enquiry received!</p>
                <p className="text-xs opacity-90 mt-0.5">Our team will get back to you on your phone/email shortly.</p>
                <button
                  type="button"
                  onClick={() => { setSubmitted(false); setResetSignal((n) => n + 1); }}
                  className="mt-2 text-xs font-bold underline"
                >
                  Send another message
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={form.name}
                  onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Your Name *"
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-navy-700 bg-white dark:bg-navy-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-mint-500"
                />
                <input
                  type="tel"
                  value={form.phone}
                  onChange={(e) => setForm((p) => ({ ...p, phone: e.target.value }))}
                  placeholder="Phone / WhatsApp (Optional)"
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-navy-700 bg-white dark:bg-navy-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-mint-500"
                />
              </div>
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
                placeholder="Email (Optional)"
                className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-navy-700 bg-white dark:bg-navy-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-mint-500"
              />
              <textarea
                required
                minLength={10}
                maxLength={2000}
                rows={3}
                value={form.message}
                onChange={(e) => setForm((p) => ({ ...p, message: e.target.value }))}
                placeholder="Tell us about your order, wholesale requirement, or feedback *"
                className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-navy-700 bg-white dark:bg-navy-900 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-mint-500"
              />
              <TurnstileWidget onVerify={setTurnstileToken} resetSignal={resetSignal} />
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-mint-500 hover:bg-mint-600 dark:hover:bg-mint-400 text-white font-bold text-sm transition-all disabled:opacity-50 cursor-pointer"
              >
                <FiSend className="w-4 h-4" />
                {submitting ? 'Sending...' : 'Send Enquiry'}
              </button>
            </form>
          )}
        </div>
      </LegalSection>

      <LegalSection title="2. Grievance Officer">
        <p>
          <strong>Grievance Officer, Ganesh Trades</strong><br />
          Email:{' '}
          <a href="mailto:info@ganeshtrades.com" className="text-mint-600 dark:text-mint-400 font-semibold hover:underline">info@ganeshtrades.com</a>{' '}
          · Phone: +91 80104 12539<br />
          Address: Main Market, Local<br />
          Hours: Monday to Saturday, 10:00 AM to 6:00 PM IST
        </p>
      </LegalSection>

      <LegalSection title="3. Response timelines">
        <LegalList
          items={[
            'We acknowledge complaints within 48 hours of receipt.',
            'We aim to resolve complaints within 30 days.',
            'For complaints about content or information on the platform, we acknowledge within 24 hours and aim to resolve within 15 days, as required under the IT Rules, 2021.'
          ]}
        />
      </LegalSection>

      <LegalSection title="4. Privacy and data protection complaints">
        <p>
          If you are not satisfied with our response to a privacy request, you may complain to the Data
          Protection Board of India under the Digital Personal Data Protection Act, 2023. See our{' '}
          <LegalLink to="/privacy-policy">Privacy Policy</LegalLink> for your rights and how to exercise
          them.
        </p>
      </LegalSection>

      <LegalSection title="5. Consumer complaints">
        <p>
          You may also contact the National Consumer Helpline on 1915 or visit{' '}
          <a
            href="https://consumerhelpline.gov.in"
            target="_blank"
            rel="noopener noreferrer"
            className="text-mint-600 dark:text-mint-400 font-semibold hover:underline"
          >
            consumerhelpline.gov.in
          </a>.
        </p>
      </LegalSection>

      <LegalSection title="6. Our policies">
        <LegalList
          items={[
            <>
              <LegalLink to="/privacy-policy">Privacy Policy</LegalLink>
            </>,
            <>
              <LegalLink to="/terms">Terms of Service</LegalLink>
            </>,
            <>
              <LegalLink to="/refund-policy">Refund &amp; Cancellation Policy</LegalLink>
            </>,
            <>
              <LegalLink to="/shipping-policy">Shipping &amp; Delivery Policy</LegalLink>
            </>
          ]}
        />
      </LegalSection>
    </LegalPage>
  );
}
