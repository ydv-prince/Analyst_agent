import ApiKey, { SUPPORTED_PROVIDERS } from '../models/ApiKey.js';
import { encryptCredential, decryptCredential, buildAad, rotateCredentialDek } from '../utils/vault.js';
import { validateProviderKey } from '../services/providerValidation.js';

/**
 * GET /api/keys
 * Lists all configured BYOK credentials for the authenticated user.
 * Returns only safe masked metadata (zero ciphertext/DEK leakage).
 */
export async function getKeys(req, res, next) {
  try {
    const keys = await ApiKey.find({ userId: req.user._id }).sort({ createdAt: -1 });
    return res.status(200).json({
      keys: keys.map((k) => k.toJSON())
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/keys/:provider
 * Sets or replaces the API credential for a specific provider.
 * Performs mandatory pre-storage upstream validation and envelope encryption with AAD binding.
 */
export async function setKey(req, res, next) {
  try {
    const { provider } = req.params;
    const { apiKey, validateOnSave } = req.body || {};

    // 1. Mandatory validation gate: validateOnSave: false is strictly prohibited
    if (validateOnSave === false) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_REQUIRED',
          message: 'Credential validation cannot be disabled. All credentials must be verified prior to storage.'
        }
      });
    }

    // 2. Validate provider name
    const normalizedProvider = (provider || '').toLowerCase().trim();
    if (!SUPPORTED_PROVIDERS.includes(normalizedProvider)) {
      return res.status(400).json({
        error: {
          code: 'UNSUPPORTED_PROVIDER',
          message: `Provider '${provider}' is not supported. Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}`
        }
      });
    }

    // 3. Validate key payload format
    if (!apiKey || typeof apiKey !== 'string' || apiKey.trim().length < 8) {
      return res.status(400).json({
        error: {
          code: 'INVALID_PAYLOAD',
          message: 'A valid API key string of at least 8 characters is required.'
        }
      });
    }

    const trimmedKey = apiKey.trim();

    // 4. Capture existing record token prior to upstream validation
    const existingKey = await ApiKey.findOne({
      userId: req.user._id,
      provider: normalizedProvider
    });

    const isReplacement = !!existingKey;
    const existingKeyId = existingKey ? existingKey._id : null;
    const expectedVersion = existingKey ? (existingKey.version ?? 0) : 0;

    // 5. Upstream Pre-Storage Verification (Mandatory)
    const validationResult = await validateProviderKey(normalizedProvider, trimmedKey);

    // 6. Fail-Closed Verification Gate: If not explicitly 'verified', halt with ZERO database writes.
    if (!validationResult || validationResult.status !== 'verified') {
      let errorCode = 'VALIDATION_FAILED';
      let staticMessage = 'Upstream validation failed. Existing credentials were preserved.';

      if (validationResult?.code === 'TIMEOUT') {
        errorCode = 'VALIDATION_TIMEOUT';
        staticMessage = 'Connection timed out while contacting provider API.';
      } else if (validationResult?.status === 'rate_limited' || validationResult?.code === 'RATE_LIMIT_EXCEEDED' || validationResult?.code === 'RATE_LIMITED') {
        errorCode = 'RATE_LIMITED';
        staticMessage = 'Upstream rate limit exceeded during key validation.';
      } else if (validationResult?.code === 'KEY_EXPIRED' || validationResult?.status === 'expired') {
        errorCode = 'EXPIRED_PROVIDER_KEY';
        staticMessage = 'The provided API key has expired.';
      } else if (
        validationResult?.code === 'INVALID_KEY' ||
        validationResult?.code === 'PERMISSION_DENIED' ||
        validationResult?.status === 'invalid'
      ) {
        errorCode = 'INVALID_PROVIDER_KEY';
        staticMessage = 'The provided API key was rejected by the provider.';
      }

      return res.status(400).json({
        error: {
          code: errorCode,
          message: staticMessage
        }
      });
    }

    // 7. Envelope encryption bound with authenticated user and provider AAD (AES-256-GCM)
    const aad = buildAad({
      userId: req.user._id.toString(),
      provider: normalizedProvider,
      contextVersion: 'v1'
    });
    const encryptedData = encryptCredential(trimmedKey, 1, aad);

    let savedKey;

    // 8. Segregated Execution: Replacement vs Initial Creation
    if (isReplacement) {
      // 8a. Replacement: Atomic conditional update matching captured version
      savedKey = await ApiKey.findOneAndUpdate(
        {
          _id: existingKeyId,
          userId: req.user._id,
          provider: normalizedProvider,
          $or: [
            { version: expectedVersion },
            { version: { $exists: false } }
          ]
        },
        {
          $set: {
            encryptedKey: encryptedData.encryptedKey,
            wrappedDek: encryptedData.wrappedDek,
            nonce: encryptedData.nonce,
            authTag: encryptedData.authTag,
            keyVersion: encryptedData.keyVersion,
            aadVersion: encryptedData.aadVersion,
            keyMask: encryptedData.keyMask,
            validationStatus: 'verified',
            lastValidatedAt: validationResult.testedAt || new Date()
          },
          $inc: { version: 1 }
        },
        {
          upsert: false,
          new: true,
          runValidators: true
        }
      );

      // Collision detection: Document was modified, deleted, or recreated during probe
      if (!savedKey) {
        return res.status(409).json({
          error: {
            code: 'STALE_CREDENTIAL_UPDATE',
            message: 'Credential was modified or deleted during validation. Please reload and retry.'
          }
        });
      }
    } else {
      // 8b. Initial Creation: Insert with duplicate key race handling
      try {
        savedKey = await ApiKey.create({
          userId: req.user._id,
          provider: normalizedProvider,
          encryptedKey: encryptedData.encryptedKey,
          wrappedDek: encryptedData.wrappedDek,
          nonce: encryptedData.nonce,
          authTag: encryptedData.authTag,
          keyVersion: encryptedData.keyVersion,
          aadVersion: encryptedData.aadVersion,
          keyMask: encryptedData.keyMask,
          validationStatus: 'verified',
          lastValidatedAt: validationResult.testedAt || new Date(),
          version: 0
        });
      } catch (insertError) {
        if (insertError.code === 11000) {
          return res.status(409).json({
            error: {
              code: 'STALE_CREDENTIAL_UPDATE',
              message: 'A credential for this provider was created concurrently. Please reload and retry.'
            }
          });
        }
        throw insertError;
      }
    }

    // 9. Return strictly allowlisted public JSON
    return res.status(200).json({
      success: true,
      key: savedKey.toJSON(),
      validation: {
        status: validationResult.status,
        testedAt: validationResult.testedAt || new Date()
      }
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/keys/:provider/validate
 * Triggers on-demand validation of an already stored provider credential.
 */
export async function validateKey(req, res, next) {
  try {
    const { provider } = req.params;
    const normalizedProvider = (provider || '').toLowerCase().trim();

    if (!SUPPORTED_PROVIDERS.includes(normalizedProvider)) {
      return res.status(400).json({
        error: {
          code: 'UNSUPPORTED_PROVIDER',
          message: `Provider '${provider}' is not supported.`
        }
      });
    }

    const keyRecord = await ApiKey.findOne({
      userId: req.user._id,
      provider: normalizedProvider
    });

    if (!keyRecord) {
      return res.status(404).json({
        error: {
          code: 'KEY_NOT_FOUND',
          message: `No credential configured for provider '${normalizedProvider}'.`
        }
      });
    }

    // Derive encryption context from authenticated user and requested provider
    const rawAadVersion = keyRecord.aadVersion;
    const contextVersion = (rawAadVersion === undefined || rawAadVersion === null || rawAadVersion === 'none')
      ? 'none'
      : rawAadVersion;

    if (contextVersion !== 'none' && contextVersion !== 'v1') {
      return res.status(500).json({
        error: {
          code: 'UNSUPPORTED_ENCRYPTION_CONTEXT',
          message: `Stored credential utilizes an unsupported encryption context version '${contextVersion}'.`
        }
      });
    }

    const aad = contextVersion === 'v1'
      ? buildAad({
          userId: req.user._id.toString(),
          provider: normalizedProvider,
          contextVersion: 'v1'
        })
      : null;

    // Decrypt in memory for validation only, verifying AAD
    const decryptedKey = decryptCredential({
      encryptedKey: keyRecord.encryptedKey,
      wrappedDek: keyRecord.wrappedDek,
      nonce: keyRecord.nonce,
      authTag: keyRecord.authTag,
      keyVersion: keyRecord.keyVersion,
      aad,
      aadVersion: contextVersion
    });

    const validationResult = await validateProviderKey(normalizedProvider, decryptedKey);

    const expectedVersion = typeof keyRecord.version === 'number' ? keyRecord.version : 0;
    const versionFilter = expectedVersion === 0
      ? { $or: [{ version: 0 }, { version: { $exists: false } }] }
      : { version: expectedVersion };

    const updatedRecord = await ApiKey.findOneAndUpdate(
      {
        _id: keyRecord._id,
        userId: req.user._id,
        ...versionFilter
      },
      {
        $set: {
          validationStatus: validationResult.status,
          lastValidatedAt: validationResult.testedAt
        }
      },
      { returnDocument: 'after' }
    );

    if (!updatedRecord) {
      return res.status(409).json({
        error: {
          code: 'STALE_CREDENTIAL_UPDATE',
          message: 'The credential was modified or deleted while validation was in progress. Please refresh and try again.'
        }
      });
    }

    return res.status(200).json({
      success: true,
      key: updatedRecord.toJSON(),
      validation: {
        status: validationResult.status,
        testedAt: validationResult.testedAt || new Date()
      }
    });
  } catch (error) {
    next(error);
  }
}

/**
 * DELETE /api/keys/:provider
 * Deletes a stored provider credential for the authenticated user.
 */
export async function deleteKey(req, res, next) {
  try {
    const { provider } = req.params;
    const normalizedProvider = (provider || '').toLowerCase().trim();

    if (!SUPPORTED_PROVIDERS.includes(normalizedProvider)) {
      return res.status(400).json({
        error: {
          code: 'UNSUPPORTED_PROVIDER',
          message: `Provider '${provider}' is not supported.`
        }
      });
    }

    const deleted = await ApiKey.findOneAndDelete({
      userId: req.user._id,
      provider: normalizedProvider
    });

    if (!deleted) {
      return res.status(404).json({
        error: {
          code: 'KEY_NOT_FOUND',
          message: `No credential configured for provider '${normalizedProvider}'.`
        }
      });
    }

    return res.status(200).json({
      success: true,
      message: `Credential for provider '${normalizedProvider}' removed successfully.`
    });
  } catch (error) {
    next(error);
  }
}

/**
 * POST /api/keys/rotate
 * Authenticated KEK rotation endpoint for the requesting user's credentials.
 * Re-wraps existing DEKs to target key version without decrypting underlying credentials.
 */
export async function rotateKeys(req, res, next) {
  try {
    const { fromVersion = 1, toVersion = 2 } = req.body || {};
    const targetVersion = parseInt(toVersion, 10);
    const sourceVersion = parseInt(fromVersion, 10);

    if (isNaN(targetVersion) || targetVersion < 1 || isNaN(sourceVersion) || sourceVersion < 1) {
      return res.status(400).json({
        error: {
          code: 'INVALID_KEY_VERSION',
          message: 'Both fromVersion and toVersion must be positive integers.'
        }
      });
    }

    if (targetVersion === sourceVersion) {
      return res.status(200).json({
        success: true,
        message: `Source and target KEK versions are identical (${targetVersion}). No credentials rotated.`,
        rotatedCount: 0,
        skippedCount: 0
      });
    }

    if (targetVersion < sourceVersion) {
      return res.status(400).json({
        error: {
          code: 'KEK_DOWNGRADE_FORBIDDEN',
          message: 'Target KEK version must be greater than source KEK version.'
        }
      });
    }

    // Ensure target KEK is available before starting rotation without leaking env variable names
    const { getKek } = await import('../utils/vault.js');
    try {
      getKek(targetVersion);
    } catch {
      return res.status(400).json({
        error: {
          code: 'INVALID_KEY_VERSION',
          message: `Target KEK version ${targetVersion} is not configured on this server.`
        }
      });
    }

    const records = await ApiKey.find({
      userId: req.user._id,
      keyVersion: sourceVersion
    });

    let rotatedCount = 0;
    let skippedCount = 0;

    for (const record of records) {
      const rotation = rotateCredentialDek(record, targetVersion);
      // Atomic conditional update enforcing user ownership and source keyVersion
      const updated = await ApiKey.findOneAndUpdate(
        {
          _id: record._id,
          userId: req.user._id,
          keyVersion: sourceVersion
        },
        {
          $set: {
            wrappedDek: rotation.wrappedDek,
            keyVersion: targetVersion
          }
        },
        { returnDocument: 'after' }
      );

      if (updated) {
        rotatedCount++;
      } else {
        skippedCount++;
      }
    }

    return res.status(200).json({
      success: true,
      message: `Successfully rotated ${rotatedCount} credential(s) to KEK version ${targetVersion}.`,
      rotatedCount,
      skippedCount
    });
  } catch (error) {
    next(error);
  }
}
