#!/bin/bash

# Script to configure S3 bucket CORS for outfit-matcher app
# This allows the frontend to load images directly from S3

BUCKET_NAME="${AWS_S3_BUCKET_NAME:?Set AWS_S3_BUCKET_NAME to your bucket name}"
FRONTEND_URL="${FRONTEND_URL:-http://localhost:5173}"

echo "🪣 Configuring CORS for S3 bucket: $BUCKET_NAME"
echo "🌐 Allowing requests from: $FRONTEND_URL"

# Create CORS configuration JSON
cat > /tmp/s3-cors.json <<EOF
{
  "CORSRules": [
    {
      "AllowedOrigins": ["$FRONTEND_URL", "http://localhost:3000", "http://localhost:5173"],
      "AllowedHeaders": ["*"],
      "AllowedMethods": ["GET", "HEAD"],
      "MaxAgeSeconds": 3000,
      "ExposeHeaders": ["ETag"]
    }
  ]
}
EOF

# Apply CORS configuration
if aws s3api put-bucket-cors --bucket "$BUCKET_NAME" --cors-configuration file:///tmp/s3-cors.json; then
    echo "✅ CORS configuration applied successfully!"
    echo ""
    echo "🔍 Verifying CORS configuration..."
    aws s3api get-bucket-cors --bucket "$BUCKET_NAME"
else
    echo "❌ Failed to apply CORS configuration"
    echo ""
    echo "Please ensure:"
    echo "1. AWS CLI is configured (run 'aws configure')"
    echo "2. You have permissions to modify the S3 bucket"
    echo "3. The bucket name is correct: $BUCKET_NAME"
    exit 1
fi

# Clean up
rm /tmp/s3-cors.json

echo ""
echo "🎉 Done! Your frontend should now be able to load images from S3."
