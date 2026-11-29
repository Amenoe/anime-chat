// 离线单元测试默认环境变量：确保无 .env.* 的干净 CI 环境也能加载 src/core/config/config
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.DB_HOST = process.env.DB_HOST || '127.0.0.1';
process.env.DB_PORT = process.env.DB_PORT || '3306';
process.env.DB_USERNAME = process.env.DB_USERNAME || 'test';
process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'test-only-password';
process.env.DB_DATABASE = process.env.DB_DATABASE || 'anime_chat_test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key';
process.env.JWT_REFRESH_SECRET =
  process.env.JWT_REFRESH_SECRET || 'test-jwt-refresh-secret-key';
process.env.MINIO_ACCESS_KEY = process.env.MINIO_ACCESS_KEY || 'test-minio';
process.env.MINIO_SECRET_KEY = process.env.MINIO_SECRET_KEY || 'test-minio';
