"""Password rules shared by the website and manage.py."""
COMMON = {'password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwerty123', 'qwertyuiop', 'iloveyou',
          'admin123', 'admin1234', 'welcome1', 'welcome123', 'letmein123', 'abc12345', 'navilink', 'navilink123', 'guest123',
          'student123', 'teacher123', 'changeme', 'changeme1', 'p@ssw0rd', 'passw0rd', '11111111', '00000000'}


def password_problem(pw, username=''):
    """Return a sentence describing what is wrong with the password, or None when it is acceptable."""
    if not isinstance(pw, str) or not 8 <= len(pw) <= 64:
        return 'The password must be 8 to 64 characters long.'
    if not any(c.isalpha() for c in pw) or not any(c.isdigit() for c in pw):
        return 'The password needs at least one letter and one number.'
    low = pw.lower()
    if low in COMMON or (username and low == username.lower()):
        return 'That password is too easy to guess. Choose another one.'
    return None
