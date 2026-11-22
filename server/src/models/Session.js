import mongoose from 'mongoose';
import { SUPPORTED_PROVIDERS } from './ApiKey.js';

const sessionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required for session ownership'],
      index: true
    },
    agentName: {
      type: String,
      default: 'Data analyst',
      trim: true
    },
    provider: {
      type: String,
      enum: {
        values: [...SUPPORTED_PROVIDERS, null],
        message: '{VALUE} is not a supported AI provider'
      },
      default: null
    },
    model: {
      type: String,
      default: 'mistral-large-latest',
      trim: true
    },
    createdAt: {
      type: Date,
      default: Date.now
    },
    environmentId: {
      type: String,
      default: null
    },
    datasetPath: {
      type: String,
      default: null
    },
    datasetSummary: {
      type: String,
      default: null
    }
  },
  {
    toJSON: {
      virtuals: true,
      transform: (doc, ret) => {
        ret.id = ret._id.toString();
        return ret;
      }
    }
  }
);

// Compound index for chronological session retrieval per tenant user
sessionSchema.index({ userId: 1, createdAt: -1 });

export const Session = mongoose.model('Session', sessionSchema);
export default Session;

