import mongoose from 'mongoose';
import { SUPPORTED_PROVIDERS } from '../services/providerValidation.js';

export { SUPPORTED_PROVIDERS };
export const VALIDATION_STATUSES = ['verified', 'unverified', 'invalid', 'expired', 'rate_limited'];

const apiKeySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required for credential ownership'],
      index: true
    },
    provider: {
      type: String,
      enum: {
        values: SUPPORTED_PROVIDERS,
        message: '{VALUE} is not a supported AI provider'
      },
      required: [true, 'Provider identifier is required']
    },
    encryptedKey: {
      type: String,
      required: [true, 'Encrypted ciphertext is required']
    },
    wrappedDek: {
      type: String,
      required: [true, 'Wrapped DEK payload is required']
    },
    nonce: {
      type: String,
      required: [true, 'Credential nonce/IV is required']
    },
    authTag: {
      type: String,
      required: [true, 'Authentication tag is required']
    },
    keyVersion: {
      type: Number,
      default: 1
    },
    aadVersion: {
      type: String,
      enum: ['none', 'v1']
    },
    keyMask: {
      type: String,
      required: [true, 'Masked key preview is required']
    },
    version: {
      type: Number,
      default: 0,
      required: true
    },
    validationStatus: {
      type: String,
      enum: VALIDATION_STATUSES,
      default: 'unverified'
    },
    lastValidatedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

// Enforce unique provider per user account
apiKeySchema.index({ userId: 1, provider: 1 }, { unique: true });

// Ensure newly created records explicitly receive aadVersion 'v1'
// while preserving undefined on unmigrated legacy records hydrated from MongoDB
apiKeySchema.pre('validate', function (next) {
  if (this.isNew && !this.aadVersion) {
    this.aadVersion = 'v1';
  }
  next();
});

/**
 * Strips ciphertext, DEK, nonces, and auth tags from JSON output.
 * Guarantees zero secret leakage in API responses.
 */
apiKeySchema.methods.toJSON = function () {
  const obj = this.toObject();
  delete obj.encryptedKey;
  delete obj.wrappedDek;
  delete obj.nonce;
  delete obj.authTag;
  delete obj.keyVersion;
  delete obj.aadVersion;
  delete obj.version;
  delete obj.__v;
  return obj;
};

const ApiKey = mongoose.model('ApiKey', apiKeySchema);
export default ApiKey;
