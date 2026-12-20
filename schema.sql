-- NAVILINK database for MySQL 5.7+/8 and MariaDB 10.3+ (XAMPP works).
-- The app runs this file automatically on start. You can also import it by hand (phpMyAdmin > Import).
-- Every statement is safe to run again (CREATE TABLE IF NOT EXISTS).
-- One column per line, keys at the end - the test helper in tools/ reads this layout.

CREATE TABLE IF NOT EXISTS users (
    id INT NOT NULL AUTO_INCREMENT,
    username VARCHAR(30) NOT NULL,
    password VARCHAR(255) NOT NULL,
    role VARCHAR(10) NOT NULL,
    name VARCHAR(100) NOT NULL,
    details TEXT NULL,
    email VARCHAR(120) NOT NULL DEFAULT '',
    phone VARCHAR(20) NOT NULL DEFAULT '',
    address VARCHAR(160) NOT NULL DEFAULT '',
    avatar MEDIUMTEXT NULL,
    archived TINYINT NOT NULL DEFAULT 0,
    archived_at DATETIME NULL,
    notif_seen INT NOT NULL DEFAULT 0,
    PRIMARY KEY (id),
    UNIQUE KEY uq_users_username (username),
    KEY ix_users_arch_role (archived, role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS students (
    student_id VARCHAR(20) NOT NULL,
    name VARCHAR(100) NOT NULL,
    program VARCHAR(40) NOT NULL,
    status VARCHAR(20) NOT NULL,
    year_level VARCHAR(40) NOT NULL DEFAULT '',
    guardian VARCHAR(120) NOT NULL DEFAULT '',
    contact VARCHAR(20) NOT NULL DEFAULT '',
    archived TINYINT NOT NULL DEFAULT 0,
    archived_at DATETIME NULL,
    PRIMARY KEY (student_id),
    KEY ix_students_arch_id (archived, student_id),
    KEY ix_students_arch_prog (archived, program)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS events (
    id INT NOT NULL AUTO_INCREMENT,
    ts DATE NOT NULL,
    title VARCHAR(100) NOT NULL,
    detail VARCHAR(160) NOT NULL,
    PRIMARY KEY (id),
    KEY ix_events_ts (ts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS announcements (
    id INT NOT NULL AUTO_INCREMENT,
    text TEXT NOT NULL,
    created DATE NOT NULL,
    image MEDIUMTEXT NULL,
    PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS notifications (
    id INT NOT NULL AUTO_INCREMENT,
    kind VARCHAR(20) NOT NULL,
    text VARCHAR(255) NOT NULL,
    link VARCHAR(100) NOT NULL,
    at DATETIME NOT NULL,
    ref_id INT NOT NULL DEFAULT 0,
    PRIMARY KEY (id),
    KEY ix_notif_ref (kind, ref_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS schedules (
    username VARCHAR(30) NOT NULL,
    data MEDIUMTEXT NOT NULL,
    PRIMARY KEY (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS encrypted_vault (
    id INT NOT NULL AUTO_INCREMENT,
    username VARCHAR(30) NOT NULL,
    ciphertext LONGTEXT NOT NULL,
    salt VARCHAR(255) NOT NULL,
    iv VARCHAR(255) NOT NULL,
    updated_at DATETIME NOT NULL,
    PRIMARY KEY (id),
    KEY ix_vault_user (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS routes (
    id INT NOT NULL AUTO_INCREMENT,
    username VARCHAR(30) NULL,
    src VARCHAR(120) NULL,
    dst VARCHAR(120) NULL,
    algo VARCHAR(30) NULL,
    meters DOUBLE NULL,
    at DATETIME NOT NULL,
    PRIMARY KEY (id),
    KEY ix_routes_algo (algo)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS activity (
    id INT NOT NULL AUTO_INCREMENT,
    msg VARCHAR(600) NOT NULL,
    actor VARCHAR(80) NOT NULL DEFAULT '',
    role VARCHAR(20) NOT NULL DEFAULT '',
    at DATETIME NOT NULL,
    ip VARCHAR(45) NOT NULL DEFAULT '',
    sref VARCHAR(24) NOT NULL DEFAULT '',
    prev_hash CHAR(64) NOT NULL DEFAULT '',
    hash CHAR(64) NOT NULL DEFAULT '',
    PRIMARY KEY (id),
    KEY ix_activity_role (role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
    token VARCHAR(64) NOT NULL,
    username VARCHAR(30) NOT NULL,
    data TEXT NOT NULL,
    created DOUBLE NOT NULL,
    last_seen DOUBLE NOT NULL DEFAULT 0,
    PRIMARY KEY (token),
    KEY ix_sessions_user (username),
    KEY ix_sessions_created (created)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS login_attempts (
    id INT NOT NULL AUTO_INCREMENT,
    ip VARCHAR(45) NOT NULL,
    username VARCHAR(40) NOT NULL,
    at DOUBLE NOT NULL,
    PRIMARY KEY (id),
    KEY ix_attempts_ip (ip, at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS meta (
    k VARCHAR(40) NOT NULL,
    n BIGINT NOT NULL DEFAULT 0,
    v LONGTEXT NULL,
    PRIMARY KEY (k)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
