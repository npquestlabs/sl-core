import { v2 as cloudinary } from 'cloudinary'
import envConfig from './environment'

export const cloudinaryEnabled = Boolean(
  envConfig.cloudinaryCloudName &&
    envConfig.cloudinaryApiKey &&
    envConfig.cloudinaryApiSecret,
)

if (cloudinaryEnabled) {
  cloudinary.config({
    cloud_name: envConfig.cloudinaryCloudName,
    api_key: envConfig.cloudinaryApiKey,
    api_secret: envConfig.cloudinaryApiSecret,
    secure: true,
  })
}

export default cloudinary
