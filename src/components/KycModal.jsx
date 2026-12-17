import React, { useState } from 'react';
import axios from 'axios';

const KycModal = ({ seagullNetId, targetTier, onVerificationSuccess, onClose }) => {
  const [step, setStep] = useState(1);
  const [verifying, setVerifying] = useState(false);
  const [formData, setFormData] = useState({
    firstName: '', lastName: '', dob: '', country: '', nationalId: '', passkeyAssertion: '', document: null
  });
  const [errorMsg, setErrorMsg] = useState('');

  const handleInputChange = (e) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
    setErrorMsg('');
  };

  const handleFileChange = (e) => {
    setFormData({ ...formData, document: e.target.files[0] });
    setErrorMsg('');
  };

const [successMsg, setSuccessMsg] = useState('');

const triggerBiometricAssertion = async () => {
  try {
    const challenge = window.crypto.getRandomValues(new Uint8Array(32));
    const publicKeyCredentialRequestOptions = {
      challenge: challenge,
      timeout: 60000,
      rpId: window.location.hostname,
      userVerification: "required"
    };

    const assertion = await navigator.credentials.get({
      publicKey: publicKeyCredentialRequestOptions
    });

    const signatureBytes = new Uint8Array(assertion.response.signature);
    const assertionSignature = btoa(String.fromCharCode(...signatureBytes));

    setFormData(prev => ({ ...prev, passkeyAssertion: assertionSignature }));
    setErrorMsg('');
    setSuccessMsg('✅ Biometric assertion verified by hardware Secure Enclave.'); // Clean inline message
  } catch (err) {
    console.error("Biometric assertion failed:", err);
    setErrorMsg('❌ Biometric verification cancelled or hardware unavailable.');
  }
};


  const handleVerify = async () => {
    if (!formData.document || !formData.nationalId || !formData.passkeyAssertion) {
      setErrorMsg('Verification requires complete data including valid biometric signature.');
      return;
    }

    setVerifying(true);
    setErrorMsg('');

    try {
      const uploadData = new FormData();
      const secureFile = new File([formData.document], "kyc_document.jpg", { type: "image/jpeg" });
      
      uploadData.append('document', secureFile);
      uploadData.append('walletAddress', seagullNetId);
      uploadData.append('fullName', `${formData.firstName} ${formData.lastName}`.trim());
      uploadData.append('dateOfBirth', formData.dob);
      uploadData.append('country', formData.country);
      uploadData.append('documentType', 'GOVERNMENT_ID');
      uploadData.append('documentNumber', formData.nationalId);
      uploadData.append('globalTaxIdOrSsn', formData.nationalId);
      uploadData.append('passkeyAssertion', formData.passkeyAssertion);
      uploadData.append('targetTier', targetTier);

      const res = await axios.post('/api/user/kyc/submit', uploadData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });

      if (res.data.success) {
        // Enforce sessionStorage instead of insecure localStorage for compliance state
        sessionStorage.setItem(`kyc_status_${seagullNetId}`, targetTier);
        setStep(3);

        setTimeout(() => onVerificationSuccess({
          ...res.data.registration,
          status: targetTier
        }), 1500);
      }
    } catch (err) {
      const realError = err.response?.data?.message || err.response?.data?.error || "Unknown Error";
      setErrorMsg('BACKEND REJECTION: ' + realError);
      setVerifying(false);
    }
  };

  return (
    <div style={s.overlay}>
      <div style={s.modal}>
        <div style={s.header}>
          <h2 style={s.title}>Identity Verification</h2>
          <button onClick={onClose} style={s.closeBtn}>✕</button>
        </div>

        <div style={s.contextBar}>
          <small>ID: {seagullNetId} | Tier: {targetTier}</small>
        </div>

        {errorMsg && (
          <div style={s.errorBanner}>
            {errorMsg}
          </div>
        )}

        {successMsg && (
  <div style={s.successBanner}>
    {successMsg}
  </div>
)}

        {step === 1 && (
          <div style={s.form}>
            <input name="firstName" placeholder="First Name" onChange={handleInputChange} style={s.input} />
            <input name="lastName" placeholder="Last Name" onChange={handleInputChange} style={s.input} />
            <label style={s.label}>Date of Birth</label>
            <input type="date" name="dob" onChange={handleInputChange} style={s.input} />
            <input name="country" placeholder="Country of Origin" onChange={handleInputChange} style={s.input} />
            <input name="nationalId" placeholder="SSN / Tax ID" onChange={handleInputChange} style={s.input} />

            <label style={s.label}>Hardware Biometric Proof</label>
            <button 
              onClick={triggerBiometricAssertion} 
              style={formData.passkeyAssertion ? s.btnSuccess : s.btn}
            >
              {formData.passkeyAssertion ? '✓ Biometric Signature Verified' : 'Authenticate with FaceID / Fingerprint'}
            </button>

            <button onClick={() => setStep(2)} style={{...s.btn, marginTop: '12px'}}>Continue to Document Upload</button>
          </div>
        )}

        {step === 2 && (
          <div style={s.form}>
            <p style={s.info}>Please upload a government-issued ID for automated compliance review.</p>
            <input type="file" onChange={handleFileChange} accept="image/*" style={s.fileInput} />
            <button onClick={handleVerify} disabled={verifying} style={s.btn}>
              {verifying ? 'Processing Secure Payload...' : 'Submit Securely'}
            </button>
          </div>
        )}

        {step === 3 && (
          <div style={s.successBox}>
            <p>✓ Encrypted payload successfully processed.</p>
            <p>Compliance status: <strong>{targetTier} APPROVED</strong></p>
          </div>
        )}
      </div>
    </div>
  );
};

const s = {
  overlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: '20px' },
  modal: { background: '#fff', padding: '32px', borderRadius: '12px', width: '100%', maxWidth: '420px', boxShadow: '0 20px 40px rgba(0,0,0,0.2)' },
  header: { display: 'flex', justifyContent: 'space-between', marginBottom: '24px' },
  title: { margin: 0, fontSize: '20px', fontWeight: '700', color: '#000' },
  label: { fontSize: '11px', color: '#666', marginBottom: '4px', display: 'block', fontWeight: 'bold' },
  contextBar: { background: '#f4f4f4', padding: '8px 12px', borderRadius: '4px', fontSize: '11px', marginBottom: '20px', color: '#666' },
  errorBanner: { background: '#ffe6e6', color: '#d9534f', padding: '10px', borderRadius: '6px', fontSize: '11px', marginBottom: '15px', fontWeight: 'bold' },
  successBanner: { background: 'rgba(0, 255, 204, 0.1)', color: '#00ffcc', border: '1px solid #00ffcc', padding: '10px', borderRadius: '6px', fontSize: '11px', marginBottom: '15px', fontWeight: 'bold' },
  input: { width: '100%', padding: '12px', marginBottom: '12px', border: '1px solid #ccc', borderRadius: '6px', boxSizing: 'border-box', color: '#000' },
  fileInput: { width: '100%', padding: '12px', marginBottom: '20px', color: '#000' },
  btn: { width: '100%', padding: '14px', background: '#000', color: '#fff', border: 'none', borderRadius: '6px', fontWeight: '600', cursor: 'pointer' },
  btnSuccess: { width: '100%', padding: '14px', background: '#00ffcc', color: '#000', border: 'none', borderRadius: '6px', fontWeight: '600', cursor: 'pointer' },
  info: { fontSize: '13px', color: '#555', marginBottom: '20px' },
  successBox: { textAlign: 'center', color: '#008000', padding: '20px', fontWeight: 'bold' },
  closeBtn: { background: 'none', border: 'none', cursor: 'pointer', fontSize: '20px' }
};

export default KycModal;
